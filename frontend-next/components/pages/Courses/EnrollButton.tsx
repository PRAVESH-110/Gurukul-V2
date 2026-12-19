'use client';

import { useEffect } from 'react';
import Link from 'next/link';
import { Heart, Share2 } from 'lucide-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { courseAPI, userAPI } from '@/services/api';
import { useAuth } from '@/context/AuthContext';
import {
  checkEnrollment,
  enrollInCourseFlow,
  responseMessage,
  succeeded,
  type ApiResponse,
} from '@/lib/courseCheckout';
import { openRazorpayCheckout } from '@/lib/razorpayCheckout';
import toast from 'react-hot-toast';

interface EnrollButtonProps {
  courseId: string;
  isEnrolledInitial: boolean;
  isPaid: boolean;
  variant?: 'sidebar' | 'mobile';
}

type Phase = 'idle' | 'processing' | 'checkout' | 'confirming';

function storedConfirmation(key: string, value?: boolean) {
  try {
    if (value === true) sessionStorage.setItem(key, '1');
    if (value === false) sessionStorage.removeItem(key);
    return sessionStorage.getItem(key) === '1';
  } catch {
    return false;
  }
}

const EnrollButton = ({
  courseId,
  isEnrolledInitial,
  isPaid,
  variant = 'sidebar',
}: EnrollButtonProps) => {
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const identity = user as { _id?: string; id?: string } | null;
  const userId = identity?._id || identity?.id;
  const authKey = ['course-auth-state', courseId, userId];
  const phaseKey = ['course-payment-phase', courseId, userId];
  const storageKey = `course-payment-confirming:${userId}:${courseId}`;
  const { data: phase } = useQuery<Phase>({
    queryKey: phaseKey,
    queryFn: async (): Promise<Phase> => 'idle',
    initialData: 'idle',
    enabled: false,
    staleTime: Infinity,
  });
  const setPhase = (value: Phase) => queryClient.setQueryData(phaseKey, value);
  useEffect(() => {
    if (userId && storedConfirmation(storageKey)) {
      const current = queryClient.getQueryData<Phase>(phaseKey);
      if (!current || current === 'idle') queryClient.setQueryData(phaseKey, 'confirming');
    }
    // The keys are determined by these primitive values.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userId, courseId, queryClient, storageKey]);

  const { data: currentCourse } = useQuery({
    queryKey: authKey,
    queryFn: () => courseAPI.getCourse(courseId),
    enabled: !!user,
    staleTime: 30_000,
  });
  const resolvedIsEnrolled = currentCourse?.data?.course?.isEnrolled ?? isEnrolledInitial;
  const { data: wishlistData } = useQuery({
    queryKey: ['wishlist'],
    queryFn: userAPI.getWishlist,
    enabled: !!user,
    staleTime: 30_000,
  });
  const isWishlisted = wishlistData?.data?.courses?.some(
    (course: { _id: string }) => course._id === courseId,
  );
  const wishlistMutation = useMutation({
    mutationFn: () => userAPI.toggleWishlist(courseId),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['wishlist'] }),
    onError: (error: Error) => toast.error(error.message || 'Unable to update wishlist'),
  });

  const acceptEnrollment = (response: ApiResponse) => {
    queryClient.setQueryData(authKey, response);
    storedConfirmation(storageKey, false);
    setPhase('idle');
    void queryClient.invalidateQueries({ queryKey: ['course', courseId] });
    void queryClient.invalidateQueries({ queryKey: ['myCourses'] });
  };

  const recheck = async () => {
    try {
      const result = await checkEnrollment(courseAPI, courseId);
      if (result.enrolled) {
        acceptEnrollment(result.response);
        toast.success('Enrollment confirmed.');
        return true;
      }
    } catch {
      // Keep confirmation available when the server cannot be reached.
    }
    return false;
  };

  const handleEnroll = async () => {
    // Both responsive buttons share this synchronous guard.
    if (queryClient.getQueryData<Phase>(phaseKey) !== 'idle') return;
    setPhase('processing');
    try {
      const result = await enrollInCourseFlow({
        api: courseAPI,
        id: courseId,
        paid: isPaid,
        openCheckout: async (order) => {
          setPhase('checkout');
          return openRazorpayCheckout(order);
        },
        onConfirming: () => {
          storedConfirmation(storageKey, true);
          setPhase('confirming');
        },
        onVerificationError: (message) => toast.error(message),
        onEnrollment: acceptEnrollment,
      });
      if (result === 'enrolled') toast.success('Enrollment confirmed.');
      else if (result === 'confirming' || result === 'already-enrolled') {
        setPhase('confirming');
        toast('Enrollment is being confirmed. Check its status before paying again.');
      } else {
        setPhase('idle');
        if (result === 'failed') toast.error('Payment failed. Please try again.');
        else if (result === 'cancelled') toast('Payment cancelled.');
        else toast('Enrollment status could not be confirmed. Please refresh.');
      }
    } catch (error) {
      // If checkout already succeeded, retain the status check instead of offering payment again.
      if (queryClient.getQueryData<Phase>(phaseKey) !== 'confirming') setPhase('idle');
      toast.error(error instanceof Error ? error.message : 'Unable to enroll.');
    }
  };

  const handleUnenroll = async () => {
    if (queryClient.getQueryData<Phase>(phaseKey) !== 'idle') return;
    setPhase('processing');
    try {
      const response = await courseAPI.unenrollfromcourse(courseId);
      if (!succeeded(response)) throw new Error(responseMessage(response, 'Unable to unenroll.'));
      await queryClient.invalidateQueries({ queryKey: authKey });
      void queryClient.invalidateQueries({ queryKey: ['myCourses'] });
      void queryClient.invalidateQueries({ queryKey: ['course', courseId] });
      toast.success(response.data?.message || 'Successfully unenrolled!');
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Unable to unenroll.');
    } finally {
      setPhase('idle');
    }
  };

  if (!user) {
    return (
      <div className="space-y-3">
        <Link href="/register" className="w-full btn-primary block text-center text-lg py-3">
          Sign up to Enroll
        </Link>
        <Link href="/login" className="w-full btn-outline block text-center">
          Login
        </Link>
      </div>
    );
  }

  return (
    <div className="space-y-3">
      {resolvedIsEnrolled ? (
        <button className="w-full btn-danger" onClick={handleUnenroll} disabled={phase !== 'idle'}>
          {phase === 'processing' ? 'Processing...' : 'Unenroll'}
        </button>
      ) : phase === 'confirming' ? (
        <div className="space-y-2" aria-live="polite">
          <p>Confirming enrollment. Please check your status before paying again.</p>
          <button
            className="w-full btn-outline"
            onClick={async () => {
              if (!(await recheck()))
                toast('Enrollment is not confirmed yet. Please try again shortly.');
            }}
          >
            Check enrollment status
          </button>
        </div>
      ) : (
        <button
          className={`w-full btn-primary ${variant === 'sidebar' ? 'text-lg py-3' : ''}`}
          onClick={handleEnroll}
          disabled={phase !== 'idle'}
        >
          {phase === 'checkout'
            ? 'Checkout open...'
            : phase === 'processing'
              ? 'Processing...'
              : 'Enroll Now'}
        </button>
      )}

      {variant === 'sidebar' && (
        <div className="flex gap-2">
          <button
            className="flex-1 btn-outline flex items-center justify-center gap-1"
            onClick={() => wishlistMutation.mutate()}
            disabled={wishlistMutation.isPending}
          >
            <Heart className={`h-3 w-3 ${isWishlisted ? 'fill-current text-red-500' : ''}`} />
            {isWishlisted ? 'Saved' : 'Wishlist'}
          </button>
          <button
            className="flex-1 btn-outline flex items-center justify-center gap-1"
            onClick={async () => {
              await navigator.clipboard?.writeText(window.location.href);
              toast.success('Course link copied');
            }}
          >
            <Share2 className="h-3 w-3" /> Share
          </button>
        </div>
      )}
    </div>
  );
};

export default EnrollButton;
