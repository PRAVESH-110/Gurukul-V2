const getAllowedOrigins = () =>
  [
    'http://localhost:3000',
    'http://localhost:5173',
    process.env.FRONTEND_URL,
    process.env.FRONTEND_URL2,
  ].filter(Boolean);

// Vercel creates a new URL for each deployment. Allow only deployment URLs for
// this project and Vercel team; keep arbitrary *.vercel.app origins blocked.
const isGurukulVercelDeployment = (origin) =>
  /^https:\/\/gurukul-[a-z0-9-]+-pravesh-dhakals-projects\.vercel\.app$/i.test(origin);

const isAllowedOrigin = (origin, allowedOrigins = getAllowedOrigins()) =>
  !origin || allowedOrigins.includes(origin) || isGurukulVercelDeployment(origin);

const createCorsOptions = (allowedOrigins) => ({
  origin(origin, callback) {
    if (isAllowedOrigin(origin, allowedOrigins)) {
      return callback(null, true);
    }

    return callback(new Error(`CORS policy does not allow access from ${origin}`), false);
  },
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS', 'HEAD'],
  allowedHeaders: [
    'Content-Type',
    'Authorization',
    'X-Requested-With',
    'Accept',
    'X-XSRF-TOKEN',
    'Access-Control-Allow-Headers',
    'Origin',
    'Cache-Control',
    'Pragma',
    'Expires',
    'X-Auth-Token',
  ],
  exposedHeaders: [
    'Content-Range',
    'X-Content-Range',
    'X-Total-Count',
    'Set-Cookie',
    'X-XSRF-TOKEN',
    'X-Auth-Token',
  ],
  maxAge: 3600,
  preflightContinue: false,
  optionsSuccessStatus: 204,
});

module.exports = { getAllowedOrigins, isAllowedOrigin, createCorsOptions };
