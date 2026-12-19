const express = require('express');
const fs = require('fs');
const Course = require('../models/Course');
const Enrollment = require('../models/Enrollment');
const Video = require('../models/Video');
const User = require('../models/User');
const Notification = require('../models/Notification');
const notificationService = require('../services/notifications.service');
const {
  protect,
  authorize,
  optionalProtect,
  validateObjectId,
  upload,
  handleUploadErrors,
} = require('../middleware');
const { uploadToImageKit } = require('../utils');
const razorpayPayments = require('../services/razorpay.service');

const router = express.Router();

console.log('COURSES ROUTES LOADED - Registering routes...');

// @desc    Get all published courses
// @route   GET /api/courses
// @access  Public
const getCourses = async (req, res, next) => {
  try {
    console.log('getCourses called with query params:', req.query);
    const { page = 1, limit = 10, search, category, level, sort = 'createdAt' } = req.query;

    const query = { isPublished: true };
    console.log('Initial query:', query);

    // Add search filter (support regex matching for partial word and live search)
    if (search && search.trim()) {
      const term = search.trim();
      query.$or = [
        { title: { $regex: term, $options: 'i' } },
        { description: { $regex: term, $options: 'i' } },
        { subtitle: { $regex: term, $options: 'i' } },
        { tags: { $regex: term, $options: 'i' } },
      ];
    }

    // Add category filter (server-side database filter)
    if (category && category.trim() && category !== 'all') {
      query.category = new RegExp(category.trim(), 'i');
    }

    // Add level filter
    if (level && ['beginner', 'intermediate', 'advanced'].includes(level)) {
      query.level = level;
    }

    // Sort options
    let sortOption = {};
    switch (sort) {
      case 'rating':
        sortOption = { 'rating.average': -1 };
        break;
      case 'price':
      case 'price-low':
        sortOption = { price: 1 };
        break;
      case 'price-high':
        sortOption = { price: -1 };
        break;
      case 'enrollments':
      case 'popular':
        sortOption = { enrollmentCount: -1 };
        break;
      case 'newest':
        sortOption = { createdAt: -1 };
        break;
      case 'oldest':
        sortOption = { createdAt: 1 };
        break;
      default:
        sortOption = { createdAt: -1 };
    }

    console.log('Final query before database call:', query);
    console.log('Sort option:', sortOption);

    const courses = await Course.find(query)
      .select('-enrolledStudents -reviews')
      .populate('creator', 'firstName lastName avatar')
      .populate('community', 'name')
      .sort(sortOption)
      .limit(limit * 1)
      .skip((page - 1) * limit);

    const total = await Course.countDocuments(query);

    res.status(200).json({
      success: true,
      count: courses.length,
      total,
      pagination: {
        page: parseInt(page),
        limit: parseInt(limit),
        pages: Math.ceil(total / limit),
      },
      courses,
    });
  } catch (error) {
    console.error('getCourses error:', error);
    console.error('Error stack:', error.stack);
    next(error);
  }
};

// @desc    Create new course
// @route   POST /api/courses
// @access  Private (Creator and Admin only)
const createCourse = async (req, res, next) => {
  try {
    console.log('Course creation request body:', req.body);
    console.log('Course creation request file:', req.file);

    const {
      title,
      description,
      thumbnail,
      community,
      price,
      level,
      category,
      tags,
      requirements,
      learningOutcomes,
      language,
      isPublished,
      visibility,
      allowComments,
    } = req.body;

    // Validate required fields manually to provide better error messages
    const errors = [];
    if (!title) errors.push({ msg: 'Course title is required', param: 'title' });
    if (!description) errors.push({ msg: 'Course description is required', param: 'description' });
    if (!category) errors.push({ msg: 'Course category is required', param: 'category' });
    if (!level) errors.push({ msg: 'Course level is required', param: 'level' });

    if (errors.length > 0) {
      return res.status(400).json({
        success: false,
        message: 'Validation failed',
        errors,
      });
    }

    // Parse arrays if they come as strings (from FormData)
    let parsedTags = [];
    let parsedRequirements = [];
    let parsedLearningOutcomes = [];

    try {
      if (tags) {
        parsedTags = typeof tags === 'string' ? JSON.parse(tags) : tags;
      }
      if (requirements) {
        parsedRequirements =
          typeof requirements === 'string' ? JSON.parse(requirements) : requirements;
      }
      if (learningOutcomes) {
        parsedLearningOutcomes =
          typeof learningOutcomes === 'string' ? JSON.parse(learningOutcomes) : learningOutcomes;
      }
    } catch (parseError) {
      console.error('Error parsing arrays:', parseError);
    }

    // Handle thumbnail from file upload using centralized utility (DIP & DRY)
    let thumbnailUrl = thumbnail;
    if (req.file) {
      console.log('📁 Uploading image to ImageKit...');
      try {
        const uploadResult = await uploadToImageKit({
          file: req.file.path,
          fileName: req.file.filename,
          folder: 'gurukul/courses',
        });
        thumbnailUrl = uploadResult.url;
        console.log('🖼️ Thumbnail URL from ImageKit:', thumbnailUrl);

        if (fs.existsSync(req.file.path)) {
          fs.unlinkSync(req.file.path);
        }
      } catch (uploadError) {
        console.error('ImageKit upload failed:', uploadError);
        return res.status(500).json({ success: false, message: 'Failed to upload image to CDN' });
      }
    }

    const courseData = {
      title,
      description,
      thumbnail: thumbnailUrl,
      creator: req.user._id,
      community: community || undefined,
      price: parseFloat(price) || 0,
      level,
      category,
      tags: parsedTags,
      requirements: parsedRequirements,
      learningOutcomes: parsedLearningOutcomes,
      language: language || 'English',
      isPublished: isPublished !== 'false' && isPublished !== false,
      visibility:
        visibility || (isPublished !== 'false' && isPublished !== false ? 'public' : 'private'),
      allowComments: allowComments !== 'false' && allowComments !== false,
    };

    console.log('Creating course with data:', courseData);

    const course = await Course.create(courseData);
    await course.populate('creator', 'firstName lastName avatar');

    // 1. Create a persistent notification for the creator themselves
    const creatorNotif = await Notification.create({
      recipient: req.user._id,
      type: 'COURSE_CREATION',
      content: `Your course "${course.title}" has been successfully created!`,
    });

    const io = req.app.get('io');
    if (io) {
      // Send real-time push to the creator
      io.to(req.user._id.toString()).emit('new_notification', creatorNotif);

      // Broadcast new course announcement to everyone online
      if (course.isPublished)
        await notificationService.notifyConnectedUsers(io, {
          type: 'NEW_COURSE',
          content: `🎉 New Course: "${course.title}" has just been published by ${req.user.firstName} ${req.user.lastName}! Check it out!`,
        });
    }

    res.status(201).json({
      success: true,
      message: 'Course created successfully',
      course,
    });
  } catch (error) {
    console.error('Course creation error:', error);
    next(error);
  }
};

// @desc    Get course by ID
// @route   GET /api/courses/:id
// @access  Public
const getCourse = async (req, res, next) => {
  try {
    const course = await Course.findById(req.params.id)
      .populate('creator', 'firstName lastName avatar bio')
      .populate('community', 'name description')
      .populate('reviews.student', 'firstName lastName avatar');

    if (!course) {
      return res.status(404).json({
        success: false,
        message: 'Course not found',
      });
    }

    const isCreator = course.creator?._id
      ? course.creator._id.toString() === req.user?._id?.toString()
      : course.creator.toString() === req.user?._id?.toString();
    const isAdmin = req.user?.role === 'admin';
    let isEnrolled = false;
    if (req.user) {
      const enrollmentExists = await Enrollment.exists({ course: course._id, user: req.user._id });
      isEnrolled = Boolean(enrollmentExists) || course.isEnrolled(req.user._id);
    }
    if (!course.isPublished && !isEnrolled && !isCreator && !isAdmin) {
      return res.status(404).json({ success: false, message: 'Course not found' });
    }

    // Get course videos (only preview videos for non-enrolled users)
    let videos = [];
    if (req.user && (isEnrolled || isCreator || isAdmin)) {
      // User is enrolled or is the creator - show all videos
      const videoQuery = { course: course._id, isActive: true };
      if (!isCreator && !isAdmin) videoQuery.isPublished = true;
      videos = await Video.find(videoQuery)
        .sort({ order: 1 })
        .select('title description duration order isPreview thumbnailUrl');
    } else {
      // Show only preview videos
      videos = await Video.find({ course: course._id, isPreview: true, isActive: true })
        .sort({ order: 1 })
        .select('title description duration order isPreview thumbnailUrl');
    }

    const courseData = course.toObject();
    delete courseData.enrolledStudents;

    res.status(200).json({
      success: true,
      course: {
        ...courseData,
        videos,
        isEnrolled,
      },
    });
  } catch (error) {
    next(error);
  }
};

// @desc    Update course
// @route   PUT /api/courses/:id
// @access  Private (Creator and Admin only)
const updateCourse = async (req, res, next) => {
  try {
    const course = await Course.findById(req.params.id);

    if (!course) {
      return res.status(404).json({
        success: false,
        message: 'Course not found',
      });
    }

    // Check if user is creator
    if (course.creator.toString() !== req.user._id.toString() && req.user.role !== 'admin') {
      return res.status(403).json({
        success: false,
        message: 'Not authorized to update this course',
      });
    }

    // Handle thumbnail file upload if present using centralized utility (DIP & DRY)
    if (req.file) {
      try {
        const uploadResult = await uploadToImageKit({
          file: req.file.path,
          fileName: req.file.filename,
          folder: 'gurukul/courses',
        });
        course.thumbnail = uploadResult.url;
        if (fs.existsSync(req.file.path)) {
          fs.unlinkSync(req.file.path);
        }
      } catch (uploadError) {
        console.error('ImageKit upload failed during course update:', uploadError);
      }
    }

    // Update only creator-editable fields. Enrollment, ownership, stats, and
    // approval fields are server-controlled.
    const editableFields = [
      'title',
      'subtitle',
      'description',
      'community',
      'price',
      'level',
      'category',
      'subcategory',
      'language',
      'tags',
      'requirements',
      'learningOutcomes',
      'isPublished',
      'visibility',
      'settings',
      'seo',
    ];
    const arrayFields = new Set(['tags', 'requirements', 'learningOutcomes']);
    editableFields.forEach((key) => {
      if (req.body[key] === undefined || (key === 'thumbnail' && req.file)) return;
      let value = req.body[key];
      if (arrayFields.has(key) && typeof value === 'string') {
        try {
          value = JSON.parse(value);
        } catch {
          return;
        }
      }
      if (key === 'price') value = Number(value);
      if (key === 'isPublished') value = value === true || value === 'true';
      course[key] = value;
    });

    await course.save();

    // Populate after save
    const updatedCourse = await Course.findById(course._id).populate(
      'creator',
      'firstName lastName avatar',
    );

    res.status(200).json({
      success: true,
      message: 'Course updated successfully',
      course: updatedCourse,
    });
  } catch (error) {
    next(error);
  }
};

// @desc    Delete course
// @route   DELETE /api/courses/:id
// @access  Private (Creator and Admin only)
const deleteCourse = async (req, res, next) => {
  try {
    const course = await Course.findById(req.params.id);

    if (!course) {
      return res.status(404).json({
        success: false,
        message: 'Course not found',
      });
    }

    // Check if user is creator
    const isOwner = course.creator.toString() === req.user._id.toString();
    const isAdmin = req.user.role === 'admin';
    if (!isOwner && !isAdmin) {
      return res.status(403).json({
        success: false,
        message: 'Not authorized to delete this course',
      });
    }

    await Course.findByIdAndDelete(req.params.id);

    // Also delete associated videos
    await Video.deleteMany({ course: req.params.id });

    res.status(200).json({
      success: true,
      message: 'Course deleted successfully',
    });
  } catch (error) {
    next(error);
  }
};

// @desc    Enroll in course
// @route   POST /api/courses/:id/enroll
// @access  Private
const enrollInCourse = async (req, res, next) => {
  try {
    const course = await Course.findById(req.params.id);

    if (!course || !course.isPublished) {
      return res.status(404).json({
        success: false,
        message: 'Course not found or not published',
      });
    }

    // Check if already enrolled in Enrollment collection or legacy array
    const existingEnrollment = await Enrollment.findOne({ course: course._id, user: req.user._id });
    if (existingEnrollment || course.isEnrolled(req.user._id)) {
      return res.status(409).json({
        success: false,
        error: { code: 'ALREADY_ENROLLED', message: 'You are already enrolled in this course' },
        message: 'You are already enrolled in this course',
      });
    }

    const isPaidCourse = course.isFree === false && Number(course.price) > 0;
    if (isPaidCourse) {
      return res.status(402).json({
        success: false,
        error: {
          code: 'PAYMENT_REQUIRED',
          message: 'Payment is required to enroll in this course',
        },
        message: 'Payment is required to enroll in this course',
      });
    }

    // Create standalone enrollment record
    await Enrollment.create({
      course: course._id,
      user: req.user._id,
      enrolledAt: new Date(),
      completedVideos: [],
      progress: 0,
    });

    // Keep legacy array synced and increment enrollmentCount atomically
    if (!course.isEnrolled(req.user._id)) {
      course.enrolledStudents.push({
        user: req.user._id,
        enrolledAt: new Date(),
        completedVideos: [],
        progress: 0,
      });
    }
    course.enrollmentCount = (course.enrollmentCount || 0) + 1;
    await course.save();

    // Add course to user's enrolled courses
    await User.findByIdAndUpdate(req.user._id, {
      $addToSet: { enrolledCourses: course._id },
    });

    // 1. Create the permanent notification in MongoDB for the enrolling student
    const newNotif = await Notification.create({
      recipient: req.user._id,
      type: 'ENROLLMENT',
      content: `You have successfully enrolled in ${course.title}!`,
    });

    // 2. Create the permanent notification for the course creator
    const creatorNotif = await Notification.create({
      recipient: course.creator,
      type: 'ENROLLMENT_CREATOR',
      content: `👤 ${req.user.firstName} ${req.user.lastName} has enrolled in your course "${course.title}"!`,
    });

    // 3. Push them instantly to their respective Socket.io rooms
    const io = req.app.get('io');
    if (io) {
      io.to(req.user._id.toString()).emit('new_notification', newNotif);
      io.to(course.creator.toString()).emit('new_notification', creatorNotif);
    }

    res.status(200).json({
      success: true,
      message: 'Successfully enrolled in the course',
    });
  } catch (error) {
    next(error);
  }
};

router.post(
  '/:courseId/payment/order',
  protect,
  validateObjectId('courseId'),
  razorpayPayments.createOrder,
);
router.post(
  '/:courseId/payment/verify',
  protect,
  validateObjectId('courseId'),
  razorpayPayments.verifyCheckout,
);

// @desc    Unenroll from course
// @route   DELETE /api/courses/:id/unenroll
// @access  Private
const unenrollFromCourse = async (req, res, next) => {
  console.log('UNENROLL ROUTE HIT!', req.params.id, req.user?._id);
  try {
    const course = await Course.findById(req.params.id);

    if (!course) {
      return res.status(404).json({
        success: false,
        message: 'Course not found',
      });
    }

    // Check if user is enrolled
    const existingEnrollment = await Enrollment.findOne({ course: course._id, user: req.user._id });
    if (!existingEnrollment && !course.isEnrolled(req.user._id)) {
      return res.status(400).json({
        success: false,
        message: 'You are not enrolled in this course',
      });
    }

    // Delete enrollment record
    await Enrollment.deleteOne({ course: course._id, user: req.user._id });

    // Remove student from legacy array & update count
    course.enrolledStudents = (course.enrolledStudents || []).filter(
      (student) => student.user.toString() !== req.user._id.toString(),
    );
    course.enrollmentCount = Math.max(0, (course.enrollmentCount || 1) - 1);
    await course.save();

    // Remove course from user's enrolled courses
    await User.findByIdAndUpdate(req.user._id, {
      $pull: { enrolledCourses: course._id },
    });

    res.status(200).json({
      success: true,
      message: 'Successfully unenrolled from the course',
    });
  } catch (error) {
    next(error);
  }
};

// @desc    Get course videos
// @route   GET /api/courses/:id/videos
// @access  Public (Metadata only) / Private (Full access)
const getCourseVideos = async (req, res, next) => {
  try {
    const course = await Course.findById(req.params.id);

    if (!course) {
      return res.status(404).json({
        success: false,
        message: 'Course not found',
      });
    }

    // Check if user is enrolled or is the creator
    let isEnrolled = false;
    let isCreator = false;
    let isAdmin = false;

    if (req.user) {
      isEnrolled = course.isEnrolled(req.user._id || req.user.id);
      isCreator = course.creator.toString() === req.user._id.toString();
      isAdmin = req.user.role === 'admin';
    }

    if (!course.isPublished && !isEnrolled && !isCreator && !isAdmin) {
      return res.status(404).json({ success: false, message: 'Course not found' });
    }

    const videoQuery = { course: course._id, isActive: true };
    if (!isCreator && !isAdmin) videoQuery.isPublished = true;
    const videos = await Video.find(videoQuery).sort({ order: 1 });

    // If user has full access, return everything
    if (isEnrolled || isCreator || isAdmin) {
      const videosWithProgress = videos.map((video) => {
        const videoData = video.toObject();
        delete videoData.watchedBy;
        const watch = video.getWatchProgress(req.user._id);
        return {
          ...videoData,
          userProgress:
            watch?.watchTime && video.duration
              ? Math.round((watch.watchTime / video.duration) * 100)
              : 0,
          hasWatched: Boolean(watch?.completed),
        };
      });

      return res.status(200).json({
        success: true,
        videos: videosWithProgress,
      });
    }

    // If no full access, return metadata only (exclude sensitive fields)
    const videosMetadata = videos.map((video) => {
      const vidObj = video.toObject();
      delete vidObj.watchedBy;

      // If it's a preview video, keep the URL/fileId
      if (vidObj.isPreview) {
        return {
          ...vidObj,
          userProgress: 0,
          hasWatched: false,
        };
      }

      // Otherwise, remove sensitive data
      return {
        _id: vidObj._id,
        title: vidObj.title,
        description: vidObj.description,
        duration: vidObj.duration,
        order: vidObj.order,
        isPreview: vidObj.isPreview,
        thumbnail: vidObj.thumbnail,
        // Explicitly set these to null/undefined to be safe
        videoUrl: null,
        fileId: null,
        userProgress: 0,
        hasWatched: false,
      };
    });

    res.status(200).json({
      success: true,
      videos: videosMetadata,
    });
  } catch (error) {
    next(error);
  }
};

// @desc    Get enrolled students
// @route   GET /api/courses/:id/students
// @access  Private (Creator or Admin only)
const getEnrolledStudents = async (req, res, next) => {
  try {
    const course = await Course.findById(req.params.id);

    if (!course) {
      return res.status(404).json({
        success: false,
        message: 'Course not found',
      });
    }

    // Check if user is creator or admin
    const isOwner = course.creator.toString() === req.user._id.toString();
    const isAdmin = req.user.role === 'admin';
    if (!isOwner && !isAdmin) {
      return res.status(403).json({
        success: false,
        message: 'Not authorized to view students',
      });
    }

    // Read students from Enrollment collection (fast & supports scale)
    const enrollments = await Enrollment.find({ course: req.params.id })
      .populate('user', 'firstName lastName email avatar')
      .sort({ enrolledAt: -1 })
      .lean();

    res.status(200).json({
      success: true,
      students: enrollments,
    });
  } catch (error) {
    next(error);
  }
};

// @desc    Add course review
// @route   POST /api/courses/:id/review
// @access  Private (Enrolled students only)
const addCourseReview = async (req, res, next) => {
  try {
    const { rating, comment } = req.body;
    const course = await Course.findById(req.params.id);

    if (!course) {
      return res.status(404).json({
        success: false,
        message: 'Course not found',
      });
    }

    // Check if user is enrolled via Enrollment collection or legacy method
    const isEnrolledInCollection = await Enrollment.exists({
      course: course._id,
      user: req.user._id,
    });
    if (!isEnrolledInCollection && !course.isEnrolled(req.user._id)) {
      return res.status(403).json({
        success: false,
        message: 'You must be enrolled to review this course',
      });
    }

    // Check if user already reviewed
    const existingReview = course.reviews.find(
      (review) => review.student.toString() === req.user._id.toString(),
    );

    if (existingReview) {
      return res.status(400).json({
        success: false,
        message: 'You have already reviewed this course',
      });
    }

    // Add review
    course.reviews.push({
      student: req.user._id,
      rating,
      comment,
      createdAt: new Date(),
    });

    // Recalculate average rating
    course.calculateAverageRating();
    await course.save();

    if (course.creator.toString() !== req.user._id.toString()) {
      try {
        await Notification.create({
          recipient: course.creator,
          type: 'COURSE_REVIEW',
          content: `⭐ ${req.user.firstName || 'A student'} left a ${rating}-star review on "${course.title.slice(0, 45)}"`,
          link: `/courses/${course._id}`,
          refId: course._id,
          refModel: 'Course',
        });
      } catch (notifErr) {
        console.warn('Failed to send review notification:', notifErr.message);
      }
    }

    res.status(201).json({
      success: true,
      message: 'Review added successfully',
    });
  } catch (error) {
    next(error);
  }
};

// @desc    Add a section to a course
// @route   POST /api/courses/:id/sections
// @access  Private (Creator or Admin)
const addCourseSection = async (req, res, next) => {
  try {
    const { title, description } = req.body;
    if (!title || !title.trim()) {
      return res.status(400).json({ success: false, message: 'Section title is required' });
    }

    const course = await Course.findById(req.params.id);
    if (!course) {
      return res.status(404).json({ success: false, message: 'Course not found' });
    }

    if (course.creator.toString() !== req.user._id.toString() && req.user.role !== 'admin') {
      return res.status(403).json({ success: false, message: 'Not authorized' });
    }

    const newSection = {
      title: title.trim(),
      description: description ? description.trim() : '',
      order: course.sections ? course.sections.length : 0,
      lectures: [],
    };

    course.sections.push(newSection);
    await course.save();

    res.status(201).json({
      success: true,
      message: 'Section created successfully',
      sections: course.sections,
      section: course.sections[course.sections.length - 1],
    });
  } catch (error) {
    next(error);
  }
};

// @desc    Update a course section
// @route   PUT /api/courses/:id/sections/:sectionId
// @access  Private (Creator or Admin)
const updateCourseSection = async (req, res, next) => {
  try {
    const { title, description, order } = req.body;
    const course = await Course.findById(req.params.id);
    if (!course) {
      return res.status(404).json({ success: false, message: 'Course not found' });
    }

    if (course.creator.toString() !== req.user._id.toString() && req.user.role !== 'admin') {
      return res.status(403).json({ success: false, message: 'Not authorized' });
    }

    const section = course.sections.id(req.params.sectionId);
    if (!section) {
      return res.status(404).json({ success: false, message: 'Section not found' });
    }

    if (title !== undefined) section.title = title.trim();
    if (description !== undefined) section.description = description.trim();
    if (order !== undefined) section.order = Number(order);

    await course.save();

    res.status(200).json({
      success: true,
      message: 'Section updated successfully',
      sections: course.sections,
      section,
    });
  } catch (error) {
    next(error);
  }
};

// @desc    Delete a course section
// @route   DELETE /api/courses/:id/sections/:sectionId
// @access  Private (Creator or Admin)
const deleteCourseSection = async (req, res, next) => {
  try {
    const course = await Course.findById(req.params.id);
    if (!course) {
      return res.status(404).json({ success: false, message: 'Course not found' });
    }

    if (course.creator.toString() !== req.user._id.toString() && req.user.role !== 'admin') {
      return res.status(403).json({ success: false, message: 'Not authorized' });
    }

    const section = course.sections.id(req.params.sectionId);
    if (!section) {
      return res.status(404).json({ success: false, message: 'Section not found' });
    }

    // Reset video section field for videos in this section back to 'Main'
    await Video.updateMany(
      { course: course._id, section: req.params.sectionId },
      { $set: { section: 'Main' } },
    );

    course.sections.pull(req.params.sectionId);
    await course.save();

    res.status(200).json({
      success: true,
      message: 'Section deleted successfully',
      sections: course.sections,
    });
  } catch (error) {
    next(error);
  }
};

// @desc    Get creator's courses
// @route   GET /api/courses/creator/me
// @access  Private (Creator or Admin only)
const getCreatorCourses = async (req, res, next) => {
  try {
    console.log(
      'getCreatorCourses called by user:',
      req.user._id,
      'role:',
      req.user.role,
      'query:',
      req.query,
    );
    const { search, visibility, category } = req.query;

    const baseQuery = req.user.role === 'admin' ? {} : { creator: req.user._id };
    const query = { ...baseQuery };

    if (search && search.trim()) {
      const term = search.trim();
      query.$or = [
        { title: { $regex: term, $options: 'i' } },
        { description: { $regex: term, $options: 'i' } },
        { tags: { $regex: term, $options: 'i' } },
      ];
    }

    if (visibility && visibility !== 'all') {
      const visibilityCondition =
        visibility === 'public'
          ? [{ visibility: 'public' }, { isPublished: true }]
          : [{ visibility: 'private' }, { isPublished: false }];

      if (query.$or) {
        query.$and = [{ $or: query.$or }, { $or: visibilityCondition }];
        delete query.$or;
      } else {
        query.$or = visibilityCondition;
      }
    }

    if (category && category.trim() && category !== 'all') {
      query.category = new RegExp(category.trim(), 'i');
    }

    // For admins, show all courses; for creators, show matching their query
    const courses = await Course.find(query)
      .populate('creator', 'firstName lastName avatar')
      .sort({ createdAt: -1 });

    console.log('Found courses:', courses.length);

    // Batch fetch video count for each course (O(1) instead of N countDocuments queries)
    const courseIds = courses.map((c) => c._id);
    const videoCountsAgg = await Video.aggregate([
      { $match: { course: { $in: courseIds }, isActive: true } },
      { $group: { _id: '$course', count: { $sum: 1 } } },
    ]);
    const videoCountMap = new Map(videoCountsAgg.map((v) => [v._id.toString(), v.count]));

    const coursesWithStats = courses.map((course) => {
      const videoCount = videoCountMap.get(course._id.toString()) || 0;
      const enrollmentCount = course.enrolledStudents?.length || 0;
      const courseRevenue = (course.price || 0) * enrollmentCount;

      return {
        ...course.toObject(),
        videoCount,
        status: course.status, // Keep original status
        visibility: course.visibility || (course.isPublished ? 'public' : 'private'),
        enrollmentCount,
        rating: course.rating?.average || 0,
        ratingCount: course.rating?.count || 0,
        revenue: courseRevenue,
      };
    });

    // Calculate overarching stats across all courses owned by creator
    const allCreatorCourses = await Course.find(baseQuery).select('enrolledStudents price rating');
    const totalCourses = allCreatorCourses.length;
    const totalStudents = allCreatorCourses.reduce(
      (sum, course) => sum + (course.enrolledStudents?.length || 0),
      0,
    );
    const totalRevenue = allCreatorCourses.reduce(
      (sum, course) => sum + (course.price || 0) * (course.enrolledStudents?.length || 0),
      0,
    );

    // Calculate average rating across all courses
    const coursesWithRatings = allCreatorCourses.filter(
      (course) => course.rating && course.rating.average > 0,
    );
    const averageRating =
      coursesWithRatings.length > 0
        ? coursesWithRatings.reduce((sum, course) => sum + (course.rating.average || 0), 0) /
          coursesWithRatings.length
        : 0;

    res.status(200).json({
      success: true,
      count: courses.length,
      data: {
        data: coursesWithStats,
        stats: {
          totalCourses,
          totalStudents,
          totalRevenue,
          averageRating,
        },
      },
    });
  } catch (error) {
    console.error('getCreatorCourses error:', error);
    next(error);
  }
};

// Routes
// Configure thumbnail upload
const uploadThumbnail = upload.single('thumbnail');

router.get('/', getCourses);
router.get('/test', (req, res) => {
  console.log('TEST GET ROUTE HIT!');
  res.json({ message: 'GET test works' });
});
router.get('/creator/me', protect, authorize('creator', 'admin'), getCreatorCourses);
router.post(
  '/',
  protect,
  authorize('creator', 'admin'),
  uploadThumbnail,
  handleUploadErrors,
  createCourse,
);

// Specific routes that come before the generic :id route
router.post('/:id/enroll', protect, validateObjectId('id'), enrollInCourse);
router.delete('/:id/unenroll', protect, validateObjectId('id'), (req, res, next) => {
  console.log('UNENROLL ROUTE MIDDLEWARE HIT!', {
    method: req.method,
    url: req.url,
    params: req.params,
    user: req.user?._id,
  });
  unenrollFromCourse(req, res, next);
});

// Test route to verify DELETE is working
router.delete('/:id/test-delete', (req, res) => {
  console.log('TEST DELETE ROUTE HIT!', req.params.id);
  res.json({ message: 'DELETE test works', id: req.params.id });
});

router.get('/:id/videos', optionalProtect, validateObjectId('id'), getCourseVideos);
router.get('/:id/students', protect, validateObjectId('id'), getEnrolledStudents);
router.post('/:id/review', protect, validateObjectId('id'), addCourseReview);

// Course Sections Management
router.post(
  '/:id/sections',
  protect,
  authorize('creator', 'admin'),
  validateObjectId('id'),
  addCourseSection,
);
router.put(
  '/:id/sections/:sectionId',
  protect,
  authorize('creator', 'admin'),
  validateObjectId('id'),
  updateCourseSection,
);
router.delete(
  '/:id/sections/:sectionId',
  protect,
  authorize('creator', 'admin'),
  validateObjectId('id'),
  deleteCourseSection,
);

// Generic routes that should come last
router.get('/:id', optionalProtect, validateObjectId('id'), getCourse);
router.put(
  '/:id',
  protect,
  authorize('creator', 'admin'),
  validateObjectId('id'),
  uploadThumbnail,
  handleUploadErrors,
  updateCourse,
);
router.delete('/:id', protect, validateObjectId('id'), deleteCourse);

module.exports = router;
