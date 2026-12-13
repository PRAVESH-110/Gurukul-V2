const sendEmail = async (options) => {
  const apiKey = process.env.RESEND_API_KEY;

  if (!apiKey) {
    if (process.env.NODE_ENV !== 'production') {
      console.warn('[DEV MODE] RESEND_API_KEY is not configured; email was not sent.', {
        to: options.to,
        subject: options.subject,
      });
      return { message: 'Email skipped in development (missing RESEND_API_KEY)', simulated: true };
    }
    throw new Error('Email service is not configured');
  }

  // Resend's shared test sender is valid only for testing to the account owner.
  // Production senders should be explicitly configured after domain verification.
  const fromAddress = process.env.RESEND_FROM_EMAIL || 'onboarding@resend.dev';
  const fromName = process.env.EMAIL_FROM_NAME || 'Gurukul Platform';

  try {
    const response = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from: `${fromName} <${fromAddress}>`,
        to: Array.isArray(options.to) ? options.to : [options.to],
        subject: options.subject,
        html: options.html,
        ...(options.text && { text: options.text }),
        ...(options.replyTo && { reply_to: options.replyTo }),
      }),
    });

    const result = await response.json().catch(() => ({}));
    if (!response.ok) {
      const error = new Error(result.message || 'Email provider rejected the request');
      error.statusCode = response.status;
      throw error;
    }

    console.log('Email sent:', result.id);
    return { message: 'Email sent successfully', messageId: result.id };
  } catch (error) {
    console.error('Resend email delivery failed:', error.message);
    throw new Error('Failed to send email', { cause: error });
  }
};

module.exports = sendEmail;
