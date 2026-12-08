import express from 'express';
import { submitContactMessage } from '../controllers/contactController.js';
import { optionalAuthenticate } from '../middleware/auth.js';
import { contactLimiter } from '../middleware/security.js';

const router = express.Router();

router.post('/', contactLimiter(), optionalAuthenticate, submitContactMessage);

export default router;
