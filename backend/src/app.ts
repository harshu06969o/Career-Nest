/** Express runs middleware in registration order before calling the matching route. */
import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import morgan from 'morgan';
import passport from './config/passport.js';
import { authRateLimiter, globalRateLimiter } from './middlewares/rateLimiter.js';
import authRoutes from './routes/auth.routes.js';
import studentRoutes from './routes/student.routes.js';
import jobRoutes from './routes/job.routes.js';
import eligibilityRoutes from './routes/eligibility.routes.js';
import chatRoutes from './routes/chat.routes.js';
import notificationRoutes from './routes/notification.routes.js';

const app = express();
const allowedOrigins = ['http://localhost:5173', process.env['FRONTEND_URL']];

// Use the client IP behind Render's proxy so visitors have separate rate limits.
app.set('trust proxy', 1);
app.use(helmet());
app.use(cors({
  credentials: true,
  origin(origin, callback) {
    // Health checks and other non-browser clients may omit Origin.
    if (!origin || allowedOrigins.includes(origin)) return callback(null, true);
    callback(new Error(`CORS Error: Origin ${origin} not permitted.`));
  },
}));

app.use(express.json());
app.use(morgan('dev'));
app.use(passport.initialize());
app.use(globalRateLimiter);

// This route answers as soon as Express is listening, even if Redis is still connecting.
app.get('/api/health', (_req, res) => {
  res.json({
    status: 'ok',
    timestamp: new Date().toISOString(),
    message: 'CareerNest Backend API is healthy and operational.',
  });
});

// Express joins each prefix here with the paths in its route file.
app.use('/api/auth', authRateLimiter, authRoutes);
app.use('/api/student', studentRoutes);
app.use('/api/jobs', jobRoutes);
app.use('/api/eligibility', eligibilityRoutes);
app.use('/api/chat', chatRoutes);
app.use('/api/notifications', notificationRoutes);

export default app;
