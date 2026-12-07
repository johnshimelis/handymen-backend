import Message from '../models/Message.js';
import Notification from '../models/Notification.js';
import Job from '../models/Job.js';
import Handyman from '../models/Handyman.js';
import { isValidObjectId } from '../utils/http.js';

const MAX_MESSAGE_LENGTH = 4000;

/**
 * Resolve the job's two participants and check the caller is one of them.
 * Returns { job, customerUserId, providerUserId, otherUserId } or null.
 */
const loadConversation = async (jobId, userId) => {
    if (!isValidObjectId(String(jobId))) return null;
    const job = await Job.findById(jobId);
    if (!job) return null;
    const handyman = await Handyman.findById(job.handymanId).select('userId');
    const customerUserId = String(job.customerId);
    const providerUserId = handyman ? String(handyman.userId) : null;
    const me = String(userId);
    if (me !== customerUserId && me !== providerUserId) return null;
    const otherUserId = me === customerUserId ? providerUserId : customerUserId;
    return { job, customerUserId, providerUserId, otherUserId };
};

/**
 * Send a message on a job conversation.
 * Only the job's customer and provider may send; the recipient is always the
 * other participant (a client-supplied recipientId is ignored unless it matches).
 */
export const sendMessage = async (req, res) => {
    try {
        const { jobId, recipientId } = req.body;
        const text = typeof req.body.text === 'string' ? req.body.text.trim() : '';
        const senderId = req.user._id;

        if (!jobId || !text) {
            return res.status(400).json({ success: false, message: 'Job ID and text are required' });
        }
        if (text.length > MAX_MESSAGE_LENGTH) {
            return res.status(400).json({ success: false, message: `Messages are limited to ${MAX_MESSAGE_LENGTH} characters` });
        }

        const convo = await loadConversation(jobId, senderId);
        if (!convo || !convo.otherUserId) {
            return res.status(403).json({ success: false, message: 'You are not a participant in this conversation' });
        }
        if (recipientId && String(recipientId) !== convo.otherUserId) {
            return res.status(403).json({ success: false, message: 'Recipient is not a participant in this conversation' });
        }

        const { job } = convo;
        const message = await Message.create({
            jobId: job._id,
            sender: senderId,
            recipient: convo.otherUserId,
            text,
        });

        // Touch the job so both sides see the conversation at the top of their lists.
        await Job.updateOne(
            { _id: job._id },
            { $set: { lastMessageText: text.slice(0, 200), lastMessageAt: message.createdAt || new Date() } }
        );

        const senderName = req.user.fullName || req.user.email || 'A user';
        await Notification.create({
            recipient: convo.otherUserId,
            type: 'message',
            title: 'New Message 💬',
            message: `${senderName} messaged you about ${job.category}: "${text.length > 30 ? text.substring(0, 30) + '...' : text}"`,
            data: {
                jobId: job._id,
                messageId: message._id,
                senderId,
                senderName,
                senderAvatar: req.user.profilePhoto && req.user.profilePhoto.startsWith('https://') ? req.user.profilePhoto : undefined,
                jobCategory: job.description || job.category,
            },
        });

        res.status(201).json({ success: true, message });
    } catch (error) {
        console.error('Send Message Error:', error);
        res.status(500).json({ success: false, message: 'Failed to send message' });
    }
};

/**
 * Get messages for a job. Only the job's customer and provider may read them.
 */
export const getMessagesByJob = async (req, res) => {
    try {
        const { jobId } = req.params;
        const userId = req.user._id;

        const convo = await loadConversation(jobId, userId);
        if (!convo) {
            return res.status(403).json({ success: false, message: 'You are not a participant in this conversation' });
        }

        const messages = await Message.find({ jobId: convo.job._id })
            .sort({ createdAt: 1 })
            .limit(1000)
            .populate('sender', 'fullName profilePhoto')
            .populate('recipient', 'fullName profilePhoto');

        await Message.updateMany(
            { jobId: convo.job._id, recipient: userId, status: { $ne: 'read' } },
            { $set: { status: 'read', readAt: new Date() } }
        );

        res.status(200).json({ success: true, messages });
    } catch (error) {
        console.error('Get Messages Error:', error);
        res.status(500).json({ success: false, message: 'Failed to get messages' });
    }
};

/**
 * Get total unread messages count for user
 */
export const getUnreadCount = async (req, res) => {
    try {
        const userId = req.user._id;
        const count = await Message.countDocuments({
            recipient: userId,
            status: { $ne: 'read' },
        });

        res.status(200).json({
            success: true,
            count,
        });
    } catch (error) {
        console.error('Get Unread Count Error:', error);
        res.status(500).json({
            success: false,
            message: 'Failed to get unread count',
        });
    }
};

/**
 * Get unread messages count grouped by job for current user
 */
export const getUnreadCountsByJobs = async (req, res) => {
    try {
        const userId = req.user._id;

        const counts = await Message.aggregate([
            {
                $match: {
                    recipient: userId,
                    status: { $ne: 'read' }
                }
            },
            {
                $group: {
                    _id: "$jobId",
                    count: { $sum: 1 }
                }
            }
        ]);

        const unreadMap = {};
        counts.forEach(item => {
            unreadMap[item._id] = item.count;
        });

        res.status(200).json({
            success: true,
            unreadCounts: unreadMap,
        });
    } catch (error) {
        console.error('Get Unread Counts By Jobs Error:', error);
        res.status(500).json({
            success: false,
            message: 'Failed to get unread counts',
        });
    }
};

/**
 * Get conversation list for current user (job-threaded chats).
 * This is message-based (not job-based) so it works even if the job list endpoints
 * don't include a given job for one participant.
 */
export const getMyConversations = async (req, res) => {
    try {
        const userId = req.user._id;

        const conversations = await Message.aggregate([
            {
                $match: {
                    $or: [
                        { sender: userId },
                        { recipient: userId },
                    ],
                },
            },
            // Ensure $first in the group picks the newest message per job
            { $sort: { createdAt: -1 } },
            {
                $group: {
                    _id: '$jobId',
                    lastMessageText: { $first: '$text' },
                    lastMessageAt: { $first: '$createdAt' },
                    lastSender: { $first: '$sender' },
                    lastRecipient: { $first: '$recipient' },
                },
            },
            {
                $addFields: {
                    participantId: {
                        $cond: [
                            { $eq: ['$lastSender', userId] },
                            '$lastRecipient',
                            '$lastSender',
                        ],
                    },
                    jobId: '$_id',
                },
            },
            {
                $lookup: {
                    from: 'users',
                    localField: 'participantId',
                    foreignField: '_id',
                    as: 'participant',
                },
            },
            { $unwind: { path: '$participant', preserveNullAndEmptyArrays: true } },
            {
                $lookup: {
                    from: 'jobs',
                    localField: 'jobId',
                    foreignField: '_id',
                    as: 'job',
                },
            },
            { $unwind: { path: '$job', preserveNullAndEmptyArrays: true } },
            {
                $project: {
                    _id: 0,
                    jobId: 1,
                    participantId: 1,
                    participantName: { $ifNull: ['$participant.fullName', 'User'] },
                    participantAvatar: '$participant.profilePhoto',
                    lastMessageText: 1,
                    lastMessageAt: 1,
                    jobCategory: {
                        $ifNull: ['$job.description', '$job.category'],
                    },
                    jobStatus: '$job.status',
                },
            },
            { $sort: { lastMessageAt: -1 } },
            { $limit: 200 },
        ]);

        res.status(200).json({
            success: true,
            count: conversations.length,
            conversations,
        });
    } catch (error) {
        console.error('Get My Conversations Error:', error);
        res.status(500).json({
            success: false,
            message: 'Failed to get conversations',
        });
    }
};
