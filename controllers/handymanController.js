import Handyman from '../models/Handyman.js';
import User from '../models/User.js';
import { calculateDistance } from '../utils/calculateDistance.js';
import { serverError, isValidObjectId } from '../utils/http.js';
import { parseAmount } from '../utils/money.js';
import { getVerificationStatus, markSubmittedByProvider, setVerificationStatus } from '../services/providerVerification.js';

const MAX_SEARCH_RESULTS = 50;

/**
 * Register as handyman
 * Creates handyman profile linked to user account
 */
export const registerHandyman = async (req, res) => {
  try {
    const userId = req.user._id;

    // Check if user already has handyman profile
    const existingHandyman = await Handyman.findOne({ userId });
    if (existingHandyman) {
      return res.status(400).json({
        success: false,
        message: 'You already have a handyman profile',
      });
    }

    // Admin accounts must not silently become provider accounts (that would drop admin access).
    if (req.user.role === 'admin') {
      return res.status(403).json({
        success: false,
        message: 'Admin accounts cannot register as providers. Use a separate account.',
      });
    }

    const {
      skillCategories,
      experience,
      serviceDescription,
      basePrice,
      priceType,
      availability,
      location,
    } = req.body;

    // Validate required fields
    if (!skillCategories || skillCategories.length === 0) {
      return res.status(400).json({
        success: false,
        message: 'Please select at least one skill category',
      });
    }

    if (!Array.isArray(skillCategories) || skillCategories.length > 20 || skillCategories.some((c) => typeof c !== 'string' || !c.trim() || c.length > 60)) {
      return res.status(400).json({
        success: false,
        message: 'Skill categories must be a list of up to 20 names',
      });
    }

    if (experience === undefined || experience === null || !Number.isFinite(Number(experience)) || Number(experience) < 0 || Number(experience) > 70) {
      return res.status(400).json({
        success: false,
        message: 'Please provide valid experience in years',
      });
    }

    if (!serviceDescription || typeof serviceDescription !== 'string' || serviceDescription.trim() === '' || serviceDescription.length > 5000) {
      return res.status(400).json({
        success: false,
        message: 'Service description is required',
      });
    }

    // Only validate basePrice if priceType is NOT "in_agreement"
    if (priceType !== 'in_agreement') {
      if (parseAmount(basePrice, { min: 0.01 }) === null) {
        return res.status(400).json({
          success: false,
          message: 'Base price must be greater than 0 ETB (or select "In Agreement")',
        });
      }
    }

    if (
      !location ||
      !Array.isArray(location.coordinates) ||
      location.coordinates.length !== 2 ||
      !location.coordinates.every((c) => Number.isFinite(Number(c)))
    ) {
      return res.status(400).json({
        success: false,
        message: 'Valid location coordinates are required',
      });
    }

    // Create handyman profile
    const handyman = new Handyman({
      userId,
      skillCategories: skillCategories.map((c) => c.trim()),
      experience: parseInt(experience, 10),
      serviceDescription: serviceDescription.trim(),
      basePrice: priceType === 'in_agreement' ? 0 : parseAmount(basePrice, { min: 0.01 }),
      priceType: ['per_hour', 'per_job', 'in_agreement'].includes(priceType) ? priceType : 'per_hour',
      availability: availability || {
        days: ['monday', 'tuesday', 'wednesday', 'thursday', 'friday'],
        hours: { start: '08:00', end: '18:00' },
      },
      location: {
        coordinates: [Number(location.coordinates[0]), Number(location.coordinates[1])], // [lon, lat]
        areaName: location.areaName || '',
        address: location.address || '',
      },
      profilePhoto: req.user.profilePhoto || '',
    });
    // A new profile enters the verification queue; only an admin decision can approve it.
    setVerificationStatus(handyman, 'SUBMITTED');

    await handyman.save();

    if (req.user.role !== 'handyman') {
      await User.updateOne({ _id: userId }, { role: 'handyman' });
    }

    res.status(201).json({
      success: true,
      message: 'Handyman profile created successfully',
      handyman: {
        id: handyman._id,
        skillCategories: handyman.skillCategories,
        experience: handyman.experience,
        basePrice: handyman.basePrice,
        rating: handyman.rating,
        isVerified: handyman.isVerified,
        verificationStatus: handyman.verificationStatus,
      },
    });
  } catch (error) {
    console.error('Register Handyman Error:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to create handyman profile',
    });
  }
};

/**
 * Get handyman profile
 */
export const getHandymanProfile = async (req, res) => {
  try {
    const handyman = await Handyman.findOne({ userId: req.user._id }).populate(
      'userId',
      'fullName phoneNumber profilePhoto'
    );

    if (!handyman) {
      return res.status(404).json({
        success: false,
        message: 'Handyman profile not found',
      });
    }

    const json = handyman.toObject();
    json.verificationStatus = getVerificationStatus(handyman);
    res.status(200).json({
      success: true,
      handyman: json,
    });
  } catch (error) {
    console.error('Get Handyman Profile Error:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to get handyman profile',
    });
  }
};

/**
 * Update handyman profile
 */
export const updateHandymanProfile = async (req, res) => {
  try {
    const handyman = await Handyman.findOne({ userId: req.user._id });

    if (!handyman) {
      return res.status(404).json({
        success: false,
        message: 'Handyman profile not found',
      });
    }

    const {
      skillCategories,
      experience,
      serviceDescription,
      basePrice,
      priceType,
      availability,
      location,
    } = req.body;

    if (skillCategories !== undefined) {
      if (!Array.isArray(skillCategories) || skillCategories.length === 0 || skillCategories.length > 20 || skillCategories.some((c) => typeof c !== 'string' || !c.trim() || c.length > 60)) {
        return res.status(400).json({ success: false, message: 'Skill categories must be a list of 1 to 20 names' });
      }
      handyman.skillCategories = skillCategories.map((c) => c.trim());
    }
    if (experience !== undefined) {
      const years = parseInt(experience, 10);
      if (!Number.isFinite(years) || years < 0 || years > 70) {
        return res.status(400).json({ success: false, message: 'Please provide valid experience in years' });
      }
      handyman.experience = years;
    }
    if (serviceDescription !== undefined) {
      if (typeof serviceDescription !== 'string' || !serviceDescription.trim() || serviceDescription.length > 5000) {
        return res.status(400).json({ success: false, message: 'Service description is required (max 5000 characters)' });
      }
      handyman.serviceDescription = serviceDescription.trim();
    }
    if (priceType !== undefined) {
      if (!['per_hour', 'per_job', 'in_agreement'].includes(priceType)) {
        return res.status(400).json({ success: false, message: 'Invalid price type' });
      }
      handyman.priceType = priceType;
    }
    if (basePrice !== undefined) {
      const amount = parseAmount(basePrice, { min: 0 });
      if (amount === null) return res.status(400).json({ success: false, message: 'Invalid base price' });
      handyman.basePrice = amount;
    }
    if (availability) handyman.availability = availability;
    if (location && Array.isArray(location.coordinates) && location.coordinates.length === 2) {
      if (!location.coordinates.every((c) => Number.isFinite(Number(c)))) {
        return res.status(400).json({ success: false, message: 'Valid location coordinates are required' });
      }
      handyman.location.coordinates = [Number(location.coordinates[0]), Number(location.coordinates[1])];
      if (location.areaName) handyman.location.areaName = location.areaName;
      if (location.address) handyman.location.address = location.address;
    }

    await handyman.save();

    res.status(200).json({
      success: true,
      message: 'Profile updated successfully',
      handyman,
    });
  } catch (error) {
    console.error('Update Handyman Profile Error:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to update profile',
    });
  }
};

/**
 * Search nearby handymen
 * Location-based search with filtering
 */
export const searchHandymen = async (req, res) => {
  try {
    const {
      category,
      latitude,
      longitude,
      maxDistance = 10, // Default 10km radius
      minRating = 0,
      maxPrice,
      sortBy = 'distance', // distance, rating, price
      locationName, // New parameter for text-based location search
    } = req.query;

    const escapeRegex = (str) => String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

    // Build query. Suspended providers never appear in public search.
    const query = { isActive: true, verificationStatus: { $ne: 'SUSPENDED' } };
    if (req.query.verified === 'true') query.isVerified = true;

    // 1. Geography-based search (if coordinates provided)
    if (latitude && longitude) {
      const lat = parseFloat(latitude);
      const lon = parseFloat(longitude);
      const km = Math.min(Math.max(parseFloat(maxDistance) || 10, 0.1), 200);
      if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) {
        return res.status(400).json({ success: false, message: 'Invalid location coordinates' });
      }
      const radius = km * 1000; // Convert km to meters

      query['location.coordinates'] = {
        $near: {
          $geometry: {
            type: 'Point',
            coordinates: [lon, lat],
          },
          $maxDistance: radius,
        },
      };
    }
    // 2. Text-based location search (if no coordinates but locationName provided)
    else if (locationName) {
      const raw = String(locationName).trim().slice(0, 200);

      // If the user searches for the entire city, bypass specific area filtering
      // since the current app scope is entirely within Addis Ababa.
      if (raw.toLowerCase() !== 'addis ababa' && raw.toLowerCase() !== 'addis ababa (anywhere)') {
        const normalized = raw.replace(/\s+/g, ' ');
        const stopWords = new Set(['', 'the', 'of', 'in', 'at', 'and', 'or', 'city', 'region', 'zone', 'subcity']);
        const parts = normalized
          .split(/[,\-\/]/g)
          .flatMap((p) => p.trim().split(/\s+/g))
          .map((p) => p.trim())
          .filter((p) => p.length >= 3 && !stopWords.has(p.toLowerCase()));

        const uniqueParts = [...new Set(parts)];
        const pattern = uniqueParts.length > 0 ? uniqueParts.map(escapeRegex).join('|') : escapeRegex(normalized);
        const searchRegex = new RegExp(pattern, 'i');
        query['$or'] = [
          { 'location.areaName': searchRegex },
          { 'location.address': searchRegex },
        ];
      }
    }
    // 3. Fallback: Require either coordinates or locationName
    else {
      return res.status(400).json({
        success: false,
        message: 'Either location coordinates or location name is required',
      });
    }

    // Filter by category (free-text insensitive matching across categories and description)
    if (category) {
      const catRegex = new RegExp(escapeRegex(String(category).trim().slice(0, 100)), 'i');

      // If we already have an $or (from locationName), we must use $and to combine them.
      const searchCondition = {
        $or: [
          { skillCategories: catRegex },
          { serviceDescription: catRegex }
        ]
      };

      if (query['$or']) {
        if (!query['$and']) query['$and'] = [];
        // Push the location $or
        query['$and'].push({ $or: query['$or'] });
        delete query['$or'];
        // Push the category $or
        query['$and'].push(searchCondition);
      } else if (query['$and']) {
        query['$and'].push(searchCondition);
      } else {
        query['$or'] = searchCondition.$or;
      }
    }

    // Filter by rating
    const minRatingNum = parseFloat(minRating);
    if (Number.isFinite(minRatingNum) && minRatingNum > 0) {
      query['rating.average'] = { $gte: Math.min(minRatingNum, 5) };
    }

    // Execute query
    // Execute query
    let handymen = await Handyman.find(query)
      .populate('userId', 'fullName phoneNumber profilePhoto')
      .limit(MAX_SEARCH_RESULTS);

    // Calculate distances and filter by price
    const handymenWithDistance = handymen
      .map((handyman) => {
        const [handymanLon, handymanLat] = handyman.location.coordinates;
        let distance = 0;

        // Only calculate distance if search coordinates were provided
        if (latitude && longitude) {
          const lat = parseFloat(latitude);
          const lon = parseFloat(longitude);
          distance = calculateDistance(lat, lon, handymanLat, handymanLon);
        }

        return {
          ...handyman.toObject(),
          distance: parseFloat(distance.toFixed(2)),
        };
      })
      .filter((h) => {
        // Filter by max price if provided (skip "in_agreement" pricing)
        if (maxPrice && h.priceType !== 'in_agreement' && h.basePrice > parseFloat(maxPrice)) {
          return false;
        }
        return true;
      });

    // Sort results
    if (sortBy === 'distance' && latitude && longitude) {
      handymenWithDistance.sort((a, b) => a.distance - b.distance);
    } else if (sortBy === 'rating') {
      handymenWithDistance.sort((a, b) => (b.rating?.average || 0) - (a.rating?.average || 0));
    } else if (sortBy === 'price') {
      // Sort by price: "in_agreement" comes last, then by basePrice
      handymenWithDistance.sort((a, b) => {
        if (a.priceType === 'in_agreement' && b.priceType !== 'in_agreement') return 1;
        if (a.priceType !== 'in_agreement' && b.priceType === 'in_agreement') return -1;
        if (a.priceType === 'in_agreement' && b.priceType === 'in_agreement') return 0;
        return (a.basePrice || 0) - (b.basePrice || 0);
      });
    }

    res.status(200).json({
      success: true,
      count: handymenWithDistance.length,
      handymen: handymenWithDistance,
    });
  } catch (error) {
    console.error('Search Handymen Error:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to search handymen',
    });
  }
};

/**
 * Get handyman by ID (public profile)
 */
export const getHandymanById = async (req, res) => {
  try {
    const { id } = req.params;

    if (!isValidObjectId(id)) {
      return res.status(404).json({ success: false, message: 'Handyman not found' });
    }

    // The id may be a Handyman._id or the provider's User._id.
    const handyman = await Handyman.findOne({ $or: [{ _id: id }, { userId: id }] })
      .populate('userId', 'fullName phoneNumber profilePhoto')
      .select('-availability -verificationNote');

    if (!handyman) {
      return res.status(404).json({
        success: false,
        message: 'Handyman not found',
      });
    }

    res.status(200).json({
      success: true,
      handyman,
    });
  } catch (error) {
    console.error('Get Handyman By ID Error:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to get handyman',
    });
  }
};


/**
 * POST /handymen/profile/me/submit-verification
 * Provider (re)submits their profile for review after registering, being asked
 * for more information, or being rejected. Never approves anything by itself.
 */
export const submitForVerification = async (req, res) => {
  try {
    const handyman = await Handyman.findOne({ userId: req.user._id });
    if (!handyman) {
      return res.status(404).json({ success: false, message: 'Handyman profile not found' });
    }
    const current = getVerificationStatus(handyman);
    if (!markSubmittedByProvider(handyman)) {
      return res.status(409).json({
        success: false,
        message: `Your profile is currently ${current.replace(/_/g, ' ').toLowerCase()} and cannot be resubmitted.`,
        verificationStatus: current,
      });
    }
    await handyman.save();
    res.status(200).json({ success: true, message: 'Profile submitted for review', verificationStatus: handyman.verificationStatus });
  } catch (error) {
    return serverError(res, error, 'Failed to submit profile for review', 'submitForVerification');
  }
};
