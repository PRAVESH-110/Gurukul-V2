'use client';

import React, { useState } from 'react';
import { useRouter } from 'next/navigation';
import { useForm } from 'react-hook-form';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { communityAPI } from '@/services/api';
import { useAuth } from '@/context/AuthContext';
import { Users, Upload, Globe, Lock } from 'lucide-react';
import toast from 'react-hot-toast';

const CreateCommunity = () => {
  const router = useRouter();
  const queryClient = useQueryClient();
  const { user } = useAuth();

  const [banner, setBanner] = useState(null);
  const [bannerPreview, setBannerPreview] = useState(null);
  const [avatar, setAvatar] = useState(null);
  const [avatarPreview, setAvatarPreview] = useState(null);

  const {
    register,
    handleSubmit,
    formState: { errors },
    watch,
  } = useForm();

  const handleBannerChange = (e) => {
    const file = e.target.files[0];
    if (file) {
      setBanner(file);
      const reader = new FileReader();
      reader.onloadend = () => {
        setBannerPreview(reader.result);
      };
      reader.readAsDataURL(file);
    }
  };

  const handleAvatarChange = (e) => {
    const file = e.target.files[0];
    if (file) {
      setAvatar(file);
      const reader = new FileReader();
      reader.onloadend = () => {
        setAvatarPreview(reader.result);
      };
      reader.readAsDataURL(file);
    }
  };

  const createCommunityMutation = useMutation({
    mutationFn: async (formData) => {
      const response = await communityAPI.createCommunity(formData);
      return response.data;
    },
    onMutate: async (submittedInfo) => {
      // 1. Cancel outgoing queries
      await queryClient.cancelQueries({ queryKey: ['creatorCommunities'] });
      await queryClient.cancelQueries({ queryKey: ['communities'] });
      await queryClient.cancelQueries({ queryKey: ['myCommunities'] });

      // 2. Snapshot previous query data
      const previousCreatorCommunities = queryClient.getQueriesData({
        queryKey: ['creatorCommunities'],
      });
      const previousCommunities = queryClient.getQueriesData({ queryKey: ['communities'] });
      const previousMyCommunities = queryClient.getQueriesData({ queryKey: ['myCommunities'] });

      // 3. Construct optimistic community
      const tempId = `temp-${Date.now()}`;
      const optimisticCommunity = {
        _id: tempId,
        name: submittedInfo.name,
        description: submittedInfo.description,
        category: submittedInfo.category,
        type: submittedInfo.type || 'public',
        isPrivate: submittedInfo.type === 'private',
        banner: submittedInfo.bannerPreview || '/assets/data_science_banner.png',
        avatar: submittedInfo.avatarPreview || '/logo.png',
        creator: user
          ? {
              _id: user._id || user.id,
              firstName: user.firstName,
              lastName: user.lastName,
              name:
                `${user.firstName || ''} ${user.lastName || ''}`.trim() || user.name || 'Creator',
              email: user.email,
              avatar: user.avatar,
            }
          : null,
        membersCount: 1,
        postsCount: 0,
        status: 'active',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };

      // 4. Optimistically update creatorCommunities cache
      queryClient.setQueriesData({ queryKey: ['creatorCommunities'] }, (old) => {
        if (!old) return old;
        if (old?.data?.data?.data && Array.isArray(old.data.data.data)) {
          return {
            ...old,
            data: {
              ...old.data,
              data: {
                ...old.data.data,
                data: [optimisticCommunity, ...old.data.data.data],
                stats: {
                  ...old.data.data.stats,
                  totalCommunities: (old.data.data.stats?.totalCommunities || 0) + 1,
                },
              },
            },
          };
        }
        return old;
      });

      // 5. Optimistically update public communities list cache
      queryClient.setQueriesData({ queryKey: ['communities'] }, (old) => {
        if (!old) return old;
        if (old?.data?.communities && Array.isArray(old.data.communities)) {
          return {
            ...old,
            data: {
              ...old.data,
              communities: [optimisticCommunity, ...old.data.communities],
              total: (old.data.total || 0) + 1,
            },
          };
        }
        if (old?.data?.data?.data && Array.isArray(old.data.data.data)) {
          return {
            ...old,
            data: {
              ...old.data,
              data: {
                ...old.data.data,
                data: [optimisticCommunity, ...old.data.data.data],
              },
            },
          };
        }
        return old;
      });

      // 6. Optimistically update myCommunities cache
      queryClient.setQueriesData({ queryKey: ['myCommunities'] }, (old) => {
        if (!old) return old;
        if (old?.data?.data?.data && Array.isArray(old.data.data.data)) {
          return {
            ...old,
            data: {
              ...old.data,
              data: {
                ...old.data.data,
                data: [optimisticCommunity, ...old.data.data.data],
              },
            },
          };
        }
        return old;
      });

      // Set individual community query cache
      queryClient.setQueryData(['community', tempId], {
        success: true,
        community: optimisticCommunity,
        data: { community: optimisticCommunity },
      });

      return { previousCreatorCommunities, previousCommunities, previousMyCommunities, tempId };
    },
    onError: (err, variables, context) => {
      // Rollback to snapshots
      if (context?.previousCreatorCommunities) {
        context.previousCreatorCommunities.forEach(([key, val]) =>
          queryClient.setQueryData(key, val),
        );
      }
      if (context?.previousCommunities) {
        context.previousCommunities.forEach(([key, val]) => queryClient.setQueryData(key, val));
      }
      if (context?.previousMyCommunities) {
        context.previousMyCommunities.forEach(([key, val]) => queryClient.setQueryData(key, val));
      }

      console.error('Error creating community:', err);
      const errorMessage =
        err.response?.data?.message ||
        err.response?.data?.errors?.[0]?.msg ||
        err.message ||
        'Failed to create community';
      toast.error(errorMessage);
    },
    onSuccess: (data, variables, context) => {
      const realComm = data?.community || data?.data?.community || data?.data;
      const realCommId = realComm?._id || data?.community?._id;

      if (realComm && realCommId) {
        queryClient.setQueryData(['community', realCommId], {
          success: true,
          community: realComm,
          data: { community: realComm },
        });

        // Replace temp community in creatorCommunities
        queryClient.setQueriesData({ queryKey: ['creatorCommunities'] }, (old) => {
          if (!old?.data?.data?.data) return old;
          return {
            ...old,
            data: {
              ...old.data,
              data: {
                ...old.data.data,
                data: old.data.data.data.map((c) => (c._id === context?.tempId ? realComm : c)),
              },
            },
          };
        });

        // Replace temp in communities
        queryClient.setQueriesData({ queryKey: ['communities'] }, (old) => {
          if (!old?.data?.communities) return old;
          return {
            ...old,
            data: {
              ...old.data,
              communities: old.data.communities.map((c) =>
                c._id === context?.tempId ? realComm : c,
              ),
            },
          };
        });

        toast.success('Community created successfully!');
        router.push(`/communities/${realCommId}`);
      } else {
        toast.success('Community created successfully!');
        router.push('/creator/communities');
      }
    },
    onSettled: () => {
      // Background revalidation to sync with MongoDB
      queryClient.invalidateQueries({ queryKey: ['creatorCommunities'] });
      queryClient.invalidateQueries({ queryKey: ['communities'] });
      queryClient.invalidateQueries({ queryKey: ['myCommunities'] });
    },
  });

  const onSubmit = async (data) => {
    // Create form data for file upload
    const formData = new FormData();

    // Map form fields to backend expected format
    const communityData = {
      name: data.name,
      description: data.description,
      type: data.privacy,
      category: data.category,
      tags: data.tags ? data.tags.split(',').map((tag) => tag.trim()) : [],
    };

    Object.entries(communityData).forEach(([key, value]) => {
      if (Array.isArray(value)) {
        formData.append(key, JSON.stringify(value));
      } else if (value !== undefined && value !== null) {
        formData.append(key, value);
      }
    });

    if (banner) {
      formData.append('banner', banner);
    }

    if (avatar) {
      formData.append('avatar', avatar);
    }

    createCommunityMutation.mutate(formData);
  };

  const categories = [
    'Technology',
    'Education',
    'Business',
    'Arts & Design',
    'Health & Wellness',
    'Sports & Fitness',
    'Gaming',
    'Music',
    'Photography',
    'Cooking',
    'Travel',
    'Books & Literature',
    'Science',
    'Politics',
    'Environment',
    'Other',
  ];

  return (
    <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
      <div className="mb-8">
        <h1 className="text-3xl font-bold text-gray-900 mb-4">Create New Community</h1>
        <p className="text-gray-600">
          Build a space for like-minded people to connect and learn together
        </p>
      </div>

      <form onSubmit={handleSubmit(onSubmit)} className="space-y-8">
        <div className="bg-white rounded-lg shadow-sm border p-6">
          <h2 className="text-xl font-semibold text-gray-900 mb-6">Community Information</h2>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
            <div className="md:col-span-2">
              <label className="block text-sm font-medium text-gray-700 mb-2">
                Community Name *
              </label>
              <input
                type="text"
                {...register('name', { required: 'Community name is required' })}
                className="input w-full"
                placeholder="Enter community name"
              />
              {errors.name && <p className="text-red-600 text-sm mt-1">{errors.name.message}</p>}
            </div>

            <div className="md:col-span-2">
              <label className="block text-sm font-medium text-gray-700 mb-2">
                Community Description *
              </label>
              <textarea
                {...register('description', { required: 'Community description is required' })}
                rows={4}
                className="textarea w-full"
                placeholder="Describe what this community is about and what members can expect"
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
                Privacy Setting *
              </label>
              <select
                {...register('privacy', { required: 'Privacy setting is required' })}
                className="input w-full"
              >
                <option value="">Select privacy</option>
                <option value="public">Public - Anyone can join</option>
                <option value="private">Private - Approval required</option>
              </select>
              {errors.privacy && (
                <p className="text-red-600 text-sm mt-1">{errors.privacy.message}</p>
              )}
            </div>

            <div className="md:col-span-2">
              <label className="block text-sm font-medium text-gray-700 mb-2">
                Community Rules (Optional)
              </label>
              <textarea
                {...register('rules')}
                rows={3}
                className="textarea w-full"
                placeholder="Set community guidelines and rules for members to follow"
              />
            </div>

            <div className="md:col-span-2">
              <label className="block text-sm font-medium text-gray-700 mb-2">
                Tags (Optional)
              </label>
              <input
                type="text"
                {...register('tags')}
                className="input w-full"
                placeholder="Enter tags separated by commas (e.g., programming, javascript, web development)"
              />
              <p className="text-sm text-gray-500 mt-1">Tags help people discover your community</p>
            </div>
          </div>
        </div>

        <div className="bg-white rounded-lg shadow-sm border p-6">
          <h2 className="text-xl font-semibold text-gray-900 mb-6">Community Images</h2>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
            {/* Community Profile / Avatar Picture */}
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-2">
                Community Picture / Icon (Optional)
              </label>
              <div className="space-y-4">
                <div className="flex items-center space-x-4">
                  <input
                    type="file"
                    accept="image/*"
                    onChange={handleAvatarChange}
                    className="hidden"
                    id="avatar-upload"
                  />
                  <label htmlFor="avatar-upload" className="btn-outline cursor-pointer">
                    <Upload className="h-4 w-4 mr-2" />
                    Choose Picture
                  </label>
                </div>
                {avatarPreview ? (
                  <div className="w-24 h-24 rounded-2xl overflow-hidden border shadow-sm">
                    <img
                      src={avatarPreview}
                      alt="Avatar preview"
                      className="w-full h-full object-cover"
                    />
                  </div>
                ) : (
                  <div className="w-24 h-24 rounded-2xl border border-dashed border-gray-300 flex items-center justify-center text-gray-400">
                    <Users className="h-8 w-8" />
                  </div>
                )}
              </div>
              <p className="text-sm text-gray-500 mt-1">
                Square picture or logo (e.g., 200x200px) shown on the community badge.
              </p>
            </div>

            {/* Banner */}
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-2">
                Upload Banner Image (Optional)
              </label>
              <div className="space-y-4">
                <div className="flex items-center space-x-4">
                  <input
                    type="file"
                    accept="image/*"
                    onChange={handleBannerChange}
                    className="hidden"
                    id="banner-upload"
                  />
                  <label htmlFor="banner-upload" className="btn-outline cursor-pointer">
                    <Upload className="h-4 w-4 mr-2" />
                    Choose Banner
                  </label>
                </div>
                {bannerPreview ? (
                  <div className="w-full h-24 rounded-lg overflow-hidden border shadow-sm">
                    <img
                      src={bannerPreview}
                      alt="Banner preview"
                      className="w-full h-full object-cover"
                    />
                  </div>
                ) : (
                  <div className="w-full h-24 rounded-lg border border-dashed border-gray-300 flex items-center justify-center text-gray-400 text-sm">
                    No banner chosen
                  </div>
                )}
              </div>
              <p className="text-sm text-gray-500 mt-1">
                Recommended: 1200x300px. Displayed at the top of the community card and page.
              </p>
            </div>
          </div>
        </div>

        <div className="bg-white rounded-lg shadow-sm border p-6">
          <h2 className="text-xl font-semibold text-gray-900 mb-6">Community Settings</h2>

          <div className="space-y-4">
            <div className="flex items-center">
              <input
                type="checkbox"
                {...register('allowPosts')}
                defaultChecked
                className="h-4 w-4 text-primary-600 focus:ring-primary-500 border-gray-300 rounded"
              />
              <label className="ml-2 block text-sm text-gray-900">
                Allow members to create posts
              </label>
            </div>

            <div className="flex items-center">
              <input
                type="checkbox"
                {...register('allowEvents')}
                defaultChecked
                className="h-4 w-4 text-primary-600 focus:ring-primary-500 border-gray-300 rounded"
              />
              <label className="ml-2 block text-sm text-gray-900">
                Allow members to create events
              </label>
            </div>

            <div className="flex items-center">
              <input
                type="checkbox"
                {...register('moderateContent')}
                className="h-4 w-4 text-primary-600 focus:ring-primary-500 border-gray-300 rounded"
              />
              <label className="ml-2 block text-sm text-gray-900">
                Moderate content before publishing
              </label>
            </div>

            <div className="flex items-center">
              <input
                type="checkbox"
                {...register('isActive')}
                defaultChecked
                className="h-4 w-4 text-primary-600 focus:ring-primary-500 border-gray-300 rounded"
              />
              <label className="ml-2 block text-sm text-gray-900">
                Make community active immediately
              </label>
            </div>
          </div>
        </div>

        <div className="bg-blue-50 border border-blue-200 rounded-lg p-4">
          <div className="flex">
            <Users className="h-5 w-5 text-blue-400 mt-0.5" />
            <div className="ml-3">
              <h3 className="text-sm font-medium text-blue-800">Community Guidelines</h3>
              <div className="mt-2 text-sm text-blue-700">
                <ul className="list-disc pl-5 space-y-1">
                  <li>Foster a welcoming and inclusive environment</li>
                  <li>Encourage meaningful discussions and knowledge sharing</li>
                  <li>Respect all community members and their opinions</li>
                  <li>Keep content relevant to the community&apos;s purpose</li>
                </ul>
              </div>
            </div>
          </div>
        </div>

        <div className="flex justify-end space-x-4">
          <button
            type="button"
            onClick={() => router.push('/manage-communities')}
            className="btn-outline"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={createCommunityMutation.isPending}
            className="btn-primary"
          >
            {createCommunityMutation.isPending ? 'Creating...' : 'Create Community'}
          </button>
        </div>
      </form>
    </div>
  );
};

export default CreateCommunity;
