import ContactMessage, { CONTACT_STATUSES, CONTACT_TOPICS } from '../models/ContactMessage.js';
import { recordAudit } from '../services/auditLog.js';
import { serverError, badRequest, notFound, isValidObjectId, parsePagination } from '../utils/http.js';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const str = (v) => (typeof v === 'string' ? v.trim() : '');

/** POST /api/contact — public. Stores a message for the support team. */
export const submitContactMessage = async (req, res) => {
  try {
    const name = str(req.body.name);
    const email = str(req.body.email).toLowerCase();
    const phone = str(req.body.phone);
    const message = str(req.body.message);
    const topic = CONTACT_TOPICS.includes(req.body.topic) ? req.body.topic : 'general';

    // Honeypot field: real users never see or fill it.
    if (str(req.body.website)) return res.status(201).json({ success: true });

    if (!name || name.length > 100) return badRequest(res, 'Please enter your name (up to 100 characters).');
    if (!EMAIL_RE.test(email) || email.length > 200) return badRequest(res, 'Please enter a valid email address.');
    if (phone && !/^[+\d\s()-]{7,30}$/.test(phone)) return badRequest(res, 'Please enter a valid phone number.');
    if (message.length < 10 || message.length > 3000) {
      return badRequest(res, 'Your message should be between 10 and 3000 characters.');
    }

    const doc = await ContactMessage.create({
      name,
      email,
      phone: phone || undefined,
      topic,
      message,
      userId: req.user?._id,
    });
    return res.status(201).json({ success: true, id: doc._id });
  } catch (error) {
    return serverError(res, error, 'Could not send your message', 'submitContactMessage');
  }
};

/** GET /api/admin/contact-messages — support inbox. */
export const listContactMessages = async (req, res) => {
  try {
    const { page, limit, skip } = parsePagination(req.query);
    const query = {};
    if (CONTACT_STATUSES.includes(req.query.status)) query.status = req.query.status;
    const [messages, total, open] = await Promise.all([
      ContactMessage.find(query)
        .populate('userId', 'fullName role')
        .populate('handledBy', 'fullName')
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit),
      ContactMessage.countDocuments(query),
      ContactMessage.countDocuments({ status: { $ne: 'resolved' } }),
    ]);
    return res.status(200).json({ success: true, messages, total, open, page, pages: Math.ceil(total / limit) });
  } catch (error) {
    return serverError(res, error, 'Failed to load messages', 'listContactMessages');
  }
};

/** PATCH /api/admin/contact-messages/:id — change status / add a staff note. */
export const updateContactMessage = async (req, res) => {
  try {
    const { id } = req.params;
    if (!isValidObjectId(id)) return badRequest(res, 'Invalid message id');
    const status = req.body.status;
    const staffNote = req.body.staffNote === undefined ? undefined : str(req.body.staffNote);
    if (status !== undefined && !CONTACT_STATUSES.includes(status)) return badRequest(res, 'Invalid status');
    if (staffNote !== undefined && staffNote.length > 1000) return badRequest(res, 'Note is too long');
    if (status === undefined && staffNote === undefined) return badRequest(res, 'Nothing to update');

    const msg = await ContactMessage.findById(id);
    if (!msg) return notFound(res, 'Message not found');

    const before = { status: msg.status, staffNote: msg.staffNote };
    if (status !== undefined) msg.status = status;
    if (staffNote !== undefined) msg.staffNote = staffNote || undefined;
    msg.handledBy = req.user._id;
    msg.handledAt = new Date();
    await msg.save();

    await recordAudit(req, {
      action: 'support.message.update',
      targetType: 'ContactMessage',
      targetId: msg._id,
      before,
      after: { status: msg.status, staffNote: msg.staffNote },
    });

    await msg.populate([
      { path: 'userId', select: 'fullName role' },
      { path: 'handledBy', select: 'fullName' },
    ]);
    return res.status(200).json({ success: true, message: msg });
  } catch (error) {
    return serverError(res, error, 'Failed to update message', 'updateContactMessage');
  }
};
