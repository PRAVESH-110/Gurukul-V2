import axios from 'axios';
import { toast } from 'react-hot-toast';
import store from '@/providers/store';
import { clearCredentials, setAuthTokens } from '@/providers/store/authSlice';
import {
  clearStoredTokens,
  persistCsrfToken,
  persistTokens,
  readStoredTokens,
} from '@/providers/authStorage';

// Determine the base URL based on the environment
const getBaseUrl = () => {
  // In development, use the local backend
  if (process.env.NODE_ENV === 'development') {
    return process.env.NEXT_PUBLIC_API_URL || 'http://localhost:5001/api';
  }
  // In production, use the production URL
  return process.env.NEXT_PUBLIC_API_URL_PROD || 'https://gurukul-04ad.onrender.com/api';
};

const baseURL = getBaseUrl();
let refreshPromise = null;

const redactDebugValue = (value) => {
  if (!value || typeof value !== 'object') return value;
  if (value instanceof FormData) return '[FormData]';
  if (Array.isArray(value)) return value.map(redactDebugValue);
  return Object.fromEntries(
    Object.entries(value).map(([key, child]) => {
      if (/password|token|secret|authorization/i.test(key)) return [key, '[REDACTED]'];
      return [key, redactDebugValue(child)];
    }),
  );
};

const isAuthEndpoint = (url = '') => /\/auth\/(login|register|refresh|csrf|logout)(\?|$)/.test(url);

const tokenIsFresh = (token) => {
  try {
    const encoded = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    const payload = JSON.parse(window.atob(encoded.padEnd(Math.ceil(encoded.length / 4) * 4, '=')));
    return payload.exp * 1000 > Date.now() + 5000;
  } catch {
    return false;
  }
};

const refreshAccessToken = async (failedAccessToken) => {
  const rotate = async () => {
    const latestAccessToken = readStoredTokens().accessToken;
    if (
      latestAccessToken &&
      latestAccessToken !== failedAccessToken &&
      tokenIsFresh(latestAccessToken)
    ) {
      return latestAccessToken;
    }

    const rawClient = axios.create({ baseURL, withCredentials: true, timeout: 30000 });
    let { csrfToken } = readStoredTokens();

    if (!csrfToken) {
      const csrfResponse = await rawClient.get('/auth/csrf');
      csrfToken = csrfResponse.data?.csrfToken;
      if (!csrfToken) throw new Error('Unable to initialize CSRF protection');
      persistCsrfToken(csrfToken);
    }

    const response = await rawClient.post(
      '/auth/refresh',
      {},
      {
        headers: { 'X-XSRF-TOKEN': csrfToken },
      },
    );
    const { accessToken, csrfToken: rotatedCsrfToken } = response.data;
    if (!accessToken || !rotatedCsrfToken) throw new Error('Invalid refresh response');

    persistTokens(accessToken, rotatedCsrfToken);
    store.dispatch(setAuthTokens({ accessToken, csrfToken: rotatedCsrfToken }));
    return accessToken;
  };

  if (typeof navigator !== 'undefined' && navigator.locks?.request) {
    return navigator.locks.request('gurukul-auth-refresh', rotate);
  }
  return rotate();
};

export const refreshAccessSession = () => {
  if (!refreshPromise) {
    refreshPromise = refreshAccessToken(null).finally(() => {
      refreshPromise = null;
    });
  }
  return refreshPromise;
};

// Create axios instance with default config
const api = axios.create({
  baseURL,
  timeout: 30000,
  headers: {
    Accept: 'application/json',
    'Cache-Control': 'no-cache, no-store, must-revalidate',
    Pragma: 'no-cache',
    Expires: '0',
    'X-Requested-With': 'XMLHttpRequest',
  },
  withCredentials: true,
  validateStatus: (status) => status >= 200 && status < 500,
  crossDomain: true,
  withXSRFToken: true,
});

// Request interceptor to handle form data vs JSON
api.interceptors.request.use((config) => {
  // Don't set Content-Type for FormData, let the browser set it with the correct boundary
  if (!(config.data instanceof FormData)) {
    config.headers['Content-Type'] = 'application/json';
  }
  return config;
});

// Add a request interceptor to handle credentials
api.interceptors.request.use((config) => {
  const { accessToken, csrfToken } = readStoredTokens();
  if (accessToken) config.headers.Authorization = `Bearer ${accessToken}`;
  if (csrfToken) {
    config.headers['X-XSRF-TOKEN'] = csrfToken;
  }

  // Ensure credentials are sent with every request
  config.withCredentials = true;

  return config;
});

// Request interceptor to handle request logging
api.interceptors.request.use(
  (config) => {
    // Log request in development
    if (process.env.NEXT_PUBLIC_ENABLE_DEBUG_LOGS === 'true') {
      console.log(
        `%c ${config.method?.toUpperCase()} ${config.url}`,
        'color: #0086b3; font-weight: bold',
        { params: redactDebugValue(config.params), data: redactDebugValue(config.data) },
      );
    }

    return config;
  },
  (error) => {
    if (process.env.NEXT_PUBLIC_ENABLE_DEBUG_LOGS === 'true') {
      console.error('Request Error:', error);
    }
    return Promise.reject(error);
  },
);

// ─── Server Warm State (client-side only) ────────────────────────────────────
// Tracks whether we've had at least one successful response this session.
// Used to silently swallow the first request failure on Render free tier cold starts.
const isServerWarm = () => {
  if (typeof window === 'undefined') return true; // SSR: assume warm
  return !!sessionStorage.getItem('server_warm');
};

const markServerWarm = () => {
  if (typeof window !== 'undefined') {
    sessionStorage.setItem('server_warm', 'true');
  }
};

// Response interceptor to handle responses and errors
api.interceptors.response.use(
  async (response) => {
    // Mark server as warm on any successful response
    markServerWarm();

    // Handle successful responses
    if (process.env.NEXT_PUBLIC_ENABLE_DEBUG_LOGS === 'true') {
      console.log(
        `%c ${response.status} ${response.config.url}`,
        `color: ${response.status >= 200 && response.status < 300 ? '#4CAF50' : '#FFA000'}; font-weight: bold`,
        response.data,
      );
    }

    const requestConfig = response.config;
    if (
      response.status === 401 &&
      requestConfig &&
      !requestConfig._authRetried &&
      !isAuthEndpoint(requestConfig.url)
    ) {
      requestConfig._authRetried = true;
      try {
        const failedAccessToken =
          requestConfig.headers.Authorization || requestConfig.headers.get?.('Authorization');
        if (!refreshPromise) {
          refreshPromise = refreshAccessToken(
            failedAccessToken?.replace(/^Bearer\s+/i, '') || null,
          ).finally(() => {
            refreshPromise = null;
          });
        }
        const accessToken = await refreshPromise;
        requestConfig.headers.Authorization = `Bearer ${accessToken}`;
        return api.request(requestConfig);
      } catch (refreshError) {
        if ([401, 403].includes(refreshError.response?.status)) {
          clearStoredTokens();
          store.dispatch(clearCredentials());
          if (
            typeof window !== 'undefined' &&
            !['/login', '/register'].includes(window.location.pathname)
          ) {
            window.location.href = '/login?sessionExpired=true';
          }
        }
      }
    }

    return response;
  },
  (error) => {
    // Handle errors
    if (process.env.NEXT_PUBLIC_ENABLE_DEBUG_LOGS === 'true') {
      console.error('API Error:', error);
    }

    if (error.response) {
      // The request was made and the server responded with a status code
      // that falls out of the range of 2xx
      const { status, data } = error.response;

      // ── Cold-start silent failure ──────────────────────────────────────────
      // If server hasn't warmed up yet AND this is a gateway timeout/bad gateway (502, 503, 504),
      // fail silently so the user can retry without scary error messages while cloud container spins up.
      // Notice: 500 is Internal Server Error (server is reachable and warm, but threw an application exception).
      if (!isServerWarm() && (status === 502 || status === 503 || status === 504)) {
        console.warn(
          'First request received gateway error (server cold start), suppressing error silently:',
          error.config?.url,
        );
        return Promise.reject({
          silent: true,
          status,
          message: 'Server warming up, please retry.',
        });
      }

      if (status >= 500) {
        markServerWarm();
      }

      if (status === 401) {
        const isAuthMe = error.config?.url?.includes('/auth/me');
        // Unauthorized - redirect to login (except for silent initial auth checks)
        if (!isAuthMe && typeof window !== 'undefined') {
          if (window.location.pathname !== '/login') {
            window.location.href = '/login?sessionExpired=true';
          }
        }
      } else if (status === 403) {
        // Forbidden - show access denied
        toast.error('You do not have permission to perform this action');
      } else if (status === 404) {
        // Not found
        console.error('API Endpoint not found:', error.config.url);
      } else if (status >= 500) {
        // Server error
        toast.error('Server error. Please try again later.');
      }

      // Log detailed error in development
      if (process.env.NODE_ENV === 'development') {
        console.log('API Error:', {
          url: error.config.url,
          status: error.response.status,
          data: error.response.data,
          headers: error.response.headers,
        });
      }

      return Promise.reject({
        status: error.response.status,
        message: data.message || 'An error occurred',
        errors: data.errors,
      });
    } else if (error.request) {
      // The request was made but no response was received (network error / timeout)
      // ── Cold-start silent failure ──────────────────────────────────────────
      // Network errors on the first request are almost always a cold start.
      if (!isServerWarm()) {
        console.warn(
          'First request got no response (server cold start), suppressing error silently:',
          error.config?.url,
        );
        return Promise.reject({ silent: true, message: 'Server warming up, please retry.' });
      }
      console.error('No response from server:', error.request);
      toast.error('Unable to connect to the server. Please check your internet connection.');
    } else {
      // Something happened in setting up the request
      console.error('Request setup error:', error.message);
      toast.error('An unexpected error occurred');
    }

    return Promise.reject(error);
  },
);

// Auth API
export const authAPI = {
  login: (email, password) => api.post('/auth/login', { email, password }),
  register: (userData) => api.post('/auth/register', userData),
  logout: () => api.post('/auth/logout'),
  refresh: () => api.post('/auth/refresh'),
  getCsrf: () => api.get('/auth/csrf'),
  getProfile: () => api.get('/auth/me'),
  updateProfile: (data) => api.put('/auth/profile', data),
  forgotPassword: (email) => api.post('/auth/forgot-password', { email }),
  resetPassword: (token, password) => api.post('/auth/reset-password', { token, password }),
};

// User API
export const userAPI = {
  getUsers: (params) => api.get('/users', { params }),
  getUser: (id) => api.get(`/users/${id}`),
  updateUser: (id, data) => api.put(`/users/${id}`, data),
  deleteUser: (id) => api.delete(`/users/${id}`),
  getUserCommunities: (id, params) => api.get(`/users/${id}/communities`, { params }),
  getUserCourses: (id, params) => api.get(`/users/${id}/courses`, { params }),
  getWishlist: () => api.get('/users/me/wishlist'),
  toggleWishlist: (courseId) => api.post(`/users/me/wishlist/${courseId}`),
};

// Community API
export const communityAPI = {
  getCommunities: (params) => api.get('/communities', { params }),
  getCreatorCommunities: (params) => api.get('/communities/me', { params }),
  createCommunity: (data) => api.post('/communities', data),
  getCommunity: (id) => api.get(`/communities/${id}`),
  updateCommunity: (id, data) => api.put(`/communities/${id}`, data),
  deleteCommunity: (id) => api.delete(`/communities/${id}`),
  updateCommunityStatus: (id, status) => api.patch(`/communities/${id}/status`, { status }),
  joinCommunity: (id) => api.post(`/communities/${id}/join`),
  leaveCommunity: (id) => api.post(`/communities/${id}/leave`),
  getCommunityMembers: (id) => api.get(`/communities/${id}/members`),
  updateMemberRole: (id, userId, role) => api.put(`/communities/${id}/members/${userId}`, { role }),
  removeMember: (id, userId) => api.delete(`/communities/${id}/members/${userId}`),
  getCommunityPosts: (id, params) => api.get(`/communities/${id}/posts`, { params }),

  createPost: (communityId, formData) => {
    console.log(`Sending request to: /api/communities/${communityId}/posts`);
    return api
      .post(`/communities/${communityId}/posts`, formData, {
        headers: {
          'Content-Type': 'multipart/form-data',
        },
      })
      .catch((error) => {
        console.error('API Error:', error);
        if (error.response) {
          console.error('Response data:', error.response.data);
          console.error('Response status:', error.response.status);
          console.error('Response headers:', error.response.headers);
        } else if (error.request) {
          console.error('No response received:', error.request);
        } else {
          console.error('Error:', error.message);
        }
        return Promise.reject(error);
      });
  },
  getCommunityEvents: (id, params) => api.get(`/communities/${id}/events`, { params }),
  createEvent: (communityId, data) => api.post(`/communities/${communityId}/events`, data),
};

// Course API
export const courseAPI = {
  getCourses: (params) => api.get('/courses', { params }),
  getCreatorCourses: (params) => api.get('/courses/creator/me', { params }),
  createCourse: (data) => api.post('/courses', data),
  getCourse: (id) => api.get(`/courses/${id}`),
  updateCourse: (id, data) => api.put(`/courses/${id}`, data),
  deleteCourse: (id) => api.delete(`/courses/${id}`),
  enrollInCourse: (id) => api.post(`/courses/${id}/enroll`),
  createCoursePaymentOrder: (id) => api.post(`/courses/${id}/payment/order`),
  verifyCoursePayment: (id, data) => api.post(`/courses/${id}/payment/verify`, data),
  unenrollfromcourse: (id) => api.delete(`/courses/${id}/unenroll`),
  getCourseVideos: (id) => api.get(`/videos/course/${id}`),
  getEnrolledStudents: (id) => api.get(`/courses/${id}/students`),
  addCourseReview: (id, data) => api.post(`/courses/${id}/review`, data),
  addCourseSection: (courseId, data) => api.post(`/courses/${courseId}/sections`, data),
  updateCourseSection: (courseId, sectionId, data) =>
    api.put(`/courses/${courseId}/sections/${sectionId}`, data),
  deleteCourseSection: (courseId, sectionId) =>
    api.delete(`/courses/${courseId}/sections/${sectionId}`),
};

// Video API
export const videoAPI = {
  createVideo: (data) => api.post('/videos', data),

  // Enhanced video upload with ImageKit.io
  uploadVideo: (file, onProgress) => {
    const formData = new FormData();
    formData.append('file', file);

    return api.post('/upload/video', formData, {
      headers: { 'Content-Type': 'multipart/form-data' },
      timeout: 600000, // 10 minutes for video upload (max 100MB)
      onUploadProgress: onProgress
        ? (progressEvent) => {
            const percentCompleted = Math.round((progressEvent.loaded * 100) / progressEvent.total);
            onProgress(percentCompleted);
          }
        : undefined,
    });
  },

  // Server-side video upload (fallback for CORS issues)
  uploadVideoToServer: (file, onProgress) => {
    const formData = new FormData();
    formData.append('file', file);

    return api.post('/upload/video', formData, {
      headers: { 'Content-Type': 'multipart/form-data' },
      timeout: 600000, // 10 minutes for video upload
      onUploadProgress: onProgress
        ? (progressEvent) => {
            const percentCompleted = Math.round((progressEvent.loaded * 100) / progressEvent.total);
            onProgress(percentCompleted);
          }
        : undefined,
    });
  },

  // ImageKit.io video upload via server (primary method)
  uploadVideoToImageKit: async (file, onProgress) => {
    try {
      console.log(
        '🎬 Starting video upload:',
        file.name,
        `(${Math.round(file.size / 1024 / 1024)}MB)`,
      );
      console.log('📡 Uploading via server to ImageKit...');

      const serverResponse = await videoAPI.uploadVideoToServer(file, onProgress);
      console.log('✅ Video uploaded successfully to ImageKit!');

      return {
        url: serverResponse.data.url,
        fileId: serverResponse.data.fileId,
        name: serverResponse.data.name,
        size: serverResponse.data.size,
        thumbnailUrl: serverResponse.data.thumbnailUrl,
      };
    } catch (error) {
      console.error('❌ Video upload failed:', error);
      throw new Error(`Upload failed: ${error.response?.data?.message || error.message}`);
    }
  },

  getVideo: (id) => api.get(`/videos/${id}`),
  updateVideo: (id, data) => api.put(`/videos/${id}`, data),
  deleteVideo: (id) => api.delete(`/videos/${id}`),
  updateWatchProgress: (id, progress, watchTime = 0, position = 0) =>
    api.post(`/videos/${id}/watch`, { progress, watchTime, position }),
  getVideoStream: (id) => `${api.defaults.baseURL}/videos/${id}/stream`,
  getImageKitAuth: () => api.get('/upload/imagekit-auth'),
  createVideoRecord: (data) => api.post('/videos', data), // Create video record after upload
  getCourseVideos: (courseId) => api.get(`/videos/course/${courseId}`), // Get videos for a specific course
};

// Post API
export const postAPI = {
  getPost: (id) => api.get(`/posts/${id}`),
  updatePost: (id, data) => api.put(`/posts/${id}`, data),
  deletePost: (id) => api.delete(`/posts/${id}`),
  toggleLike: (id) => api.post(`/posts/${id}/like`),
  addComment: (id, data) => api.post(`/posts/${id}/comments`, data),
  updateComment: (postId, commentId, data) =>
    api.put(`/posts/${postId}/comments/${commentId}`, data),
  deleteComment: (postId, commentId) => api.delete(`/posts/${postId}/comments/${commentId}`),
};

// Event API
export const eventAPI = {
  getEvent: (id) => api.get(`/events/${id}`),
  updateEvent: (id, data) => api.put(`/events/${id}`, data),
  deleteEvent: (id) => api.delete(`/events/${id}`),
  rsvpToEvent: (id, status) => api.post(`/events/${id}/attend`, { status }),
};

// Dashboard API
export const dashboardAPI = {
  getStudentDashboard: () => api.get('/dashboard/student'),
  getCreatorDashboard: () => api.get('/dashboard/creator'),
  getAnalytics: (params) => api.get('/dashboard/analytics', { params }),
};

// Upload API
export const uploadAPI = {
  uploadImage: (file, folder = 'general') => {
    const formData = new FormData();
    formData.append('image', file);
    formData.append('folder', folder);
    return api.post('/upload/image', formData, {
      headers: { 'Content-Type': 'multipart/form-data' },
    });
  },
  uploadAvatar: (file) => {
    const formData = new FormData();
    formData.append('avatar', file);
    return api.post('/upload/avatar', formData, {
      headers: { 'Content-Type': 'multipart/form-data' },
    });
  },
  getImageKitAuth: () => api.get('/upload/imagekit-auth'),
};

// Search API
export const searchAPI = {
  searchCommunities: (params) => api.get('/search/communities', { params }),
  searchCourses: (params) => api.get('/search/courses', { params }),
  searchUsers: (params) => api.get('/search/users', { params }),
  searchPosts: (params) => api.get('/search/posts', { params }),
  globalSearch: (params) => api.get('/search/global', { params }),
};

// Notification API
export const notificationAPI = {
  getNotifications: () => api.get('/notifications'),
  getUnreadCount: () => api.get('/notifications/unread-count'),
  markAsRead: (id) => api.put(`/notifications/${id}/read`),
  markAllAsRead: () => api.put('/notifications/read-all'),
  deleteNotification: (id) => api.delete(`/notifications/${id}`),
};

//chat api
export const chatAPI = {
  chat: (data) => api.post('/chat', data),
};

export default api;
