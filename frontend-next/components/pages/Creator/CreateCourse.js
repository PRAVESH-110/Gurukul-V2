'use client';

import React, { useState } from 'react';
import { useRouter } from 'next/navigation';
import { useForm } from 'react-hook-form';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { courseAPI } from '@/services/api';
import { useAuth } from '@/context/AuthContext';
import { BookOpen, Upload, DollarSign, Globe, Video } from 'lucide-react';
import toast from 'react-hot-toast';

const CreateCourse = () => {
  const router = useRouter();
  const queryClient = useQueryClient();
  const { user } = useAuth();

  const [thumbnail, setThumbnail] = useState(null);
  const [thumbnailPreview, setThumbnailPreview] = useState(null);

  const {
    register,
    handleSubmit,
    formState: { errors },
    watch,
  } = useForm();

  const handleThumbnailChange = (e) => {
    const file = e.target.files[0];
    if (file) {
      setThumbnail(file);
      const reader = new FileReader();
      reader.onloadend = () => {
        setThumbnailPreview(reader.result);
      };
      reader.readAsDataURL(file);
    }
  };

  const createCourseMutation = useMutation({
    mutationFn: async ({ payload }) => {
      const response = await courseAPI.createCourse(payload);
      return response.data;
    },
    onMutate: async ({ rawData, previewThumbnail }) => {
      // 1. Cancel outgoing queries
      await queryClient.cancelQueries({ queryKey: ['creatorCourses'] });
      await queryClient.cancelQueries({ queryKey: ['courses'] });

      // 2. Snapshot previous queries
      const previousCreatorCourses = queryClient.getQueriesData({ queryKey: ['creatorCourses'] });
      const previousCatalogCourses = queryClient.getQueriesData({ queryKey: ['courses'] });

      // 3. Construct optimistic course
      const tempId = `temp-${Date.now()}`;
      const optimisticCourse = {
        _id: tempId,
        title: rawData.title,
        description: rawData.description,
        category: rawData.category,
        level: rawData.level,
        price: parseFloat(rawData.price) || 0,
        currency: 'USD',
        isPublished: rawData.isPublished || false,
        visibility: rawData.isPublished ? 'public' : 'private',
        thumbnail: previewThumbnail || '/assets/web_dev_banner.png',
        creator: user
          ? {
              _id: user._id || user.id,
              firstName: user.firstName,
              lastName: user.lastName,
              name:
                `${user.firstName || ''} ${user.lastName || ''}`.trim() ||
                user.name ||
                'Instructor',
              email: user.email,
              avatar: user.avatar,
            }
          : null,
        enrollmentCount: 0,
        rating: 0,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        sections: [],
        lecturesCount: 0,
        duration: 0,
      };

      // 4. Optimistically update creatorCourses queries in cache
      queryClient.setQueriesData({ queryKey: ['creatorCourses'] }, (old) => {
        if (!old) return old;
        if (old?.data?.data?.data && Array.isArray(old.data.data.data)) {
          return {
            ...old,
            data: {
              ...old.data,
              data: {
                ...old.data.data,
                data: [optimisticCourse, ...old.data.data.data],
                stats: {
                  ...old.data.data.stats,
                  totalCourses: (old.data.data.stats?.totalCourses || 0) + 1,
                },
              },
            },
          };
        }
        if (Array.isArray(old?.data?.data)) {
          return {
            ...old,
            data: {
              ...old.data,
              data: [optimisticCourse, ...old.data.data],
            },
          };
        }
        return old;
      });

      // 5. Optimistically update public courses catalog in cache
      queryClient.setQueriesData({ queryKey: ['courses'] }, (old) => {
        if (!old) return old;
        if (old?.data?.courses && Array.isArray(old.data.courses)) {
          return {
            ...old,
            data: {
              ...old.data,
              courses: [optimisticCourse, ...old.data.courses],
              total: (old.data.total || 0) + 1,
            },
          };
        }
        return old;
      });

      // Set individual course query cache so immediate navigation renders without empty state
      queryClient.setQueryData(['course', tempId], {
        success: true,
        data: { course: optimisticCourse },
        course: optimisticCourse,
      });

      return { previousCreatorCourses, previousCatalogCourses, tempId };
    },
    onError: (err, variables, context) => {
      // Rollback to snapshots
      if (context?.previousCreatorCourses) {
        context.previousCreatorCourses.forEach(([key, val]) => queryClient.setQueryData(key, val));
      }
      if (context?.previousCatalogCourses) {
        context.previousCatalogCourses.forEach(([key, val]) => queryClient.setQueryData(key, val));
      }

      console.error('Course creation error:', err);
      const errorMessage = err.response?.data?.message || err.message || 'Failed to create course';

      if (err.response?.data?.errors) {
        const validationErrors = err.response.data.errors;
        const errorMessages = validationErrors.map((e) => e.msg || e.message).join(', ');
        toast.error(`Validation Error: ${errorMessages}`);
      } else {
        toast.error(errorMessage);
      }
    },
    onSuccess: (data, variables, context) => {
      const realCourse = data?.course || data?.data?.course || data?.data;
      const realCourseId = realCourse?._id || data?.course?._id;

      if (realCourse && realCourseId) {
        // Cache the newly created course under its server-assigned ID
        queryClient.setQueryData(['course', realCourseId], {
          success: true,
          data: { course: realCourse },
          course: realCourse,
        });

        // Replace optimistic placeholder with verified server record
        queryClient.setQueriesData({ queryKey: ['creatorCourses'] }, (old) => {
          if (!old?.data?.data?.data) return old;
          return {
            ...old,
            data: {
              ...old.data,
              data: {
                ...old.data.data,
                data: old.data.data.data.map((c) => (c._id === context?.tempId ? realCourse : c)),
              },
            },
          };
        });

        queryClient.setQueriesData({ queryKey: ['courses'] }, (old) => {
          if (!old?.data?.courses) return old;
          return {
            ...old,
            data: {
              ...old.data,
              courses: old.data.courses.map((c) => (c._id === context?.tempId ? realCourse : c)),
            },
          };
        });

        toast.success('Course created successfully!');
        router.push(`/courses/${realCourseId}`);
      } else {
        toast.success('Course created successfully!');
        router.push('/creator/courses');
      }
    },
    onSettled: () => {
      // Background invalidation to ensure database alignment
      queryClient.invalidateQueries({ queryKey: ['creatorCourses'] });
      queryClient.invalidateQueries({ queryKey: ['courses'] });
    },
  });

  const onSubmit = async (data) => {
    // Prepare the course data
    const courseData = {
      title: data.title,
      description: data.description,
      category: data.category,
      level: data.level,
      price: parseFloat(data.price) || 0,
      language: data.language || 'English',
      isPublished: data.isPublished || false,
      allowComments: data.allowComments !== false,
      tags: [],
      requirements: [],
      learningOutcomes: [],
    };

    let payload;
    if (thumbnail) {
      const formData = new FormData();
      Object.keys(courseData).forEach((key) => {
        if (Array.isArray(courseData[key])) {
          formData.append(key, JSON.stringify(courseData[key]));
        } else {
          formData.append(key, courseData[key]);
        }
      });
      formData.append('thumbnail', thumbnail);
      payload = formData;
    } else {
      payload = courseData;
    }

    createCourseMutation.mutate({
      payload,
      rawData: courseData,
      previewThumbnail: thumbnailPreview,
    });
  };

  const categories = [
    'Programming',
    'Design',
    'Business',
    'Marketing',
    'Data Science',
    'Photography',
    'Music',
    'Language',
    'Health & Fitness',
    'Cooking',
    'Art',
    'Other',
  ];

  return (
    <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
      <div className="mb-8">
        <h1 className="text-3xl font-bold text-gray-900 mb-4">Create New Course</h1>
        <p className="text-gray-600">
          Share your knowledge and create an engaging learning experience
        </p>
      </div>

      <form onSubmit={handleSubmit(onSubmit)} className="space-y-8">
        <div className="bg-white rounded-lg shadow-sm border p-6">
          <h2 className="text-xl font-semibold text-gray-900 mb-6">Course Information</h2>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
            <div className="md:col-span-2">
              <label className="block text-sm font-medium text-gray-700 mb-2">Course Title *</label>
              <input
                type="text"
                {...register('title', { required: 'Course title is required' })}
                className="input w-full"
                placeholder="Enter course title"
              />
              {errors.title && <p className="text-red-600 text-sm mt-1">{errors.title.message}</p>}
            </div>

            <div className="md:col-span-2">
              <label className="block text-sm font-medium text-gray-700 mb-2">
                Course Description *
              </label>
              <textarea
                {...register('description', { required: 'Course description is required' })}
                rows={4}
                className="textarea w-full"
                placeholder="Describe what students will learn in this course"
              />
              {errors.description && (
                <p className="text-red-600 text-sm mt-1">{errors.description.message}</p>
              )}
            </div>

            <div>
              <label className="block text-sm font-medium text-gray-700 mb-2">Category *</label>
              <select
                {...register('category', { required: 'Category is required' })}
                className="input w-full"
              >
                <option value="">Select a category</option>
                {categories.map((category) => (
                  <option key={category} value={category}>
                    {category}
                  </option>
                ))}
              </select>
              {errors.category && (
                <p className="text-red-600 text-sm mt-1">{errors.category.message}</p>
              )}
            </div>

            <div>
              <label className="block text-sm font-medium text-gray-700 mb-2">
                Difficulty Level *
              </label>
              <select
                {...register('level', { required: 'Difficulty level is required' })}
                className="input w-full"
              >
                <option value="">Select difficulty</option>
                <option value="beginner">Beginner</option>
                <option value="intermediate">Intermediate</option>
                <option value="advanced">Advanced</option>
              </select>
              {errors.level && <p className="text-red-600 text-sm mt-1">{errors.level.message}</p>}
            </div>

            <div>
              <label className="block text-sm font-medium text-gray-700 mb-2">Price ($) *</label>
              <div className="relative">
                <DollarSign className="absolute left-3 top-1/2 transform -translate-y-1/2 text-gray-400 h-5 w-5" />
                <input
                  type="number"
                  step="0.01"
                  min="0"
                  {...register('price', {
                    required: 'Price is required',
                    min: { value: 0, message: 'Price must be 0 or greater' },
                  })}
                  className="input w-full pl-10"
                  placeholder="0.00"
                />
              </div>
              {errors.price && <p className="text-red-600 text-sm mt-1">{errors.price.message}</p>}
              <p className="text-sm text-gray-500 mt-1">Set to 0 for free course</p>
            </div>

            <div>
              <label className="block text-sm font-medium text-gray-700 mb-2">Language</label>
              <input
                type="text"
                {...register('language')}
                className="input w-full"
                placeholder="English"
                defaultValue="English"
              />
            </div>
          </div>
        </div>

        <div className="bg-white rounded-lg shadow-sm border p-6">
          <h2 className="text-xl font-semibold text-gray-900 mb-6">Course Thumbnail</h2>

          <div className="space-y-4">
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-2">
                Upload Thumbnail Image
              </label>
              <div className="flex items-center space-x-4">
                <input
                  type="file"
                  accept="image/*"
                  onChange={handleThumbnailChange}
                  className="hidden"
                  id="thumbnail-upload"
                />
                <label htmlFor="thumbnail-upload" className="btn-outline cursor-pointer">
                  <Upload className="h-4 w-4 mr-2" />
                  Choose Image
                </label>
                {thumbnailPreview && (
                  <div className="w-20 h-20 rounded-lg overflow-hidden border">
                    <img
                      src={thumbnailPreview}
                      alt="Thumbnail preview"
                      className="w-full h-full object-cover"
                    />
                  </div>
                )}
              </div>
              <p className="text-sm text-gray-500 mt-1">
                Recommended size: 1280x720px (16:9 aspect ratio)
              </p>
            </div>
          </div>
        </div>

        <div className="bg-white rounded-lg shadow-sm border p-6">
          <h2 className="text-xl font-semibold text-gray-900 mb-6">Additional Settings</h2>

          <div className="space-y-4">
            <div className="flex items-center">
              <input
                type="checkbox"
                {...register('isPublished')}
                className="h-4 w-4 text-primary-600 focus:ring-primary-500 border-gray-300 rounded"
              />
              <label className="ml-2 block text-sm text-gray-900">Publish course immediately</label>
            </div>

            <div className="flex items-center">
              <input
                type="checkbox"
                {...register('allowComments')}
                defaultChecked
                className="h-4 w-4 text-primary-600 focus:ring-primary-500 border-gray-300 rounded"
              />
              <label className="ml-2 block text-sm text-gray-900">
                Allow student comments and discussions
              </label>
            </div>
          </div>
        </div>

        <div className="flex justify-end space-x-4">
          <button
            type="button"
            onClick={() => router.push('/manage-courses')}
            className="btn-outline"
          >
            Cancel
          </button>
          <button type="submit" disabled={createCourseMutation.isPending} className="btn-primary">
            {createCourseMutation.isPending ? 'Creating...' : 'Create Course'}
          </button>
        </div>
      </form>
    </div>
  );
};

export default CreateCourse;
