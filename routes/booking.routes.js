// routes/bookings.js
const express = require('express');
const router = express.Router();
const Booking = require('../models/Booking');
const authMiddleware = require('../middleware/auth.middleware');
const Package = require('../models/Package');
const { isValidObjectId } = require('mongoose');
const { track } = require('../services/engagement');

// fix/security-hotfix (H1): the server decides what a booking costs and its status. Only these fields come from the
// app; the package (name, category, location, price) is read from the database, the status is always "pending"
// (an admin confirms it: PUT /api/admin/bookings/:id) and the total is price x travellers x the rupee rate. Package
// prices are in US dollars; the rate is BOOKING_PKR_RATE (default 280, the app's BookingScreen.js estimate), read on
// each booking; a missing, zero or non-number value means 280.
const DEFAULT_PKR_RATE = 280;
const pkrRate = () => { const n = Number(process.env.BOOKING_PKR_RATE); return Number.isFinite(n) && n > 0 ? n : DEFAULT_PKR_RATE; };
const MAX_TRAVELERS = 50;
const PAYMENT_METHODS = ['Cash on Delivery', 'Credit Card', 'Bank Transfer'];
const str = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

/** what a booking is made of: only the fields a student may choose, plus everything the server works out */
function bookingFrom(body, user, pkg) {
  const travelers = Number(body.numberOfTravelers);
  const travelDate = new Date(body.travelDate);
  if (!Number.isInteger(travelers) || travelers < 1 || travelers > MAX_TRAVELERS) return { error: `numberOfTravelers must be a whole number from 1 to ${MAX_TRAVELERS}` };
  if (Number.isNaN(travelDate.getTime())) return { error: 'travelDate is not a date' };
  const paymentMethod = PAYMENT_METHODS.includes(body.paymentMethod) ? body.paymentMethod : 'Cash on Delivery';
  const price = Number(pkg.price) || 0;
  return {
    data: {
      userId: user._id,
      packageId: pkg._id,
      packageName: pkg.name,
      packageCategory: pkg.category,
      packageLocation: pkg.location,
      packagePrice: price,
      customerName: str(body.customerName, 120) || user.name,
      customerEmail: str(body.customerEmail, 200) || user.email,
      customerPhone: str(body.customerPhone, 40),
      travelDate,
      numberOfTravelers: travelers,
      totalAmount: Math.round(price * travelers * pkrRate()),
      specialRequests: str(body.specialRequests, 1000),
      paymentMethod,
      status: 'pending',
    },
  };
}

// Create new booking
router.post('/', authMiddleware, async (req, res) => {
  try {
    const body = req.body || {};
    const packageId = String(body.packageId || '');
    if (!isValidObjectId(packageId)) return res.status(400).json({ message: 'packageId is not valid' });
    const pkg = await Package.findById(packageId).select('name category location price').lean();
    if (!pkg) return res.status(404).json({ message: 'Package not found' });
    const { data, error } = bookingFrom(body, req.user, pkg);
    if (error) return res.status(400).json({ message: error });

    const booking = new Booking(data);
    await booking.save();

    try {
  await track(req.user._id, 'trip_booked', {
    meta: { bookingId: booking._id.toString(), packageId: booking.packageId.toString() },
    dedupeKey: `trip_book:${req.user._id}:${booking._id}`,
  });
} catch (e) {
  console.error('[engagement] trip_booked hook failed:', e.message);
}
    res.status(201).json(booking);
  } catch (error) {
    console.error('Booking creation error:', error);
    res.status(500).json({ message: 'Error creating booking', error: require("../utils/safeError")(error) });
  }
});

// Get user's bookings
router.get('/my-bookings', authMiddleware, async (req, res) => {
  try {
    console.log('Fetching bookings for user:', req.userId);
    console.log('User ID:', req.user._id);
    
    // Find bookings by either userId or customerEmail
    let bookings = await Booking.find({ 
      $or: [
        { userId: req.user._id },
        { customerEmail: req.user.email }
      ]
    }).sort({ createdAt: -1 });
    
    console.log(`Found ${bookings.length} bookings`);
    res.json(bookings);
  } catch (error) {
    console.error('Error fetching bookings:', error);
    res.status(500).json({ message: 'Error fetching bookings', error: require("../utils/safeError")(error) });
  }
});

// Get booking by ID
router.get('/:id', authMiddleware, async (req, res) => {
  try {
    const booking = await Booking.findOne({
      _id: req.params.id,
      $or: [
        { userId: req.user._id },
        { customerEmail: req.user.email }
      ]
    });
    
    if (!booking) {
      return res.status(404).json({ message: 'Booking not found' });
    }
    
    res.json(booking);
  } catch (error) {
    console.error('Error fetching booking:', error);
    res.status(500).json({ message: 'Error fetching booking', error: require("../utils/safeError")(error) });
  }
});

// Cancel booking (user can cancel pending bookings)
router.put('/cancel/:id', authMiddleware, async (req, res) => {
  try {
    const booking = await Booking.findOne({
      _id: req.params.id,
      $or: [
        { userId: req.user._id },
        { customerEmail: req.user.email }
      ]
    });
    
    if (!booking) {
      return res.status(404).json({ message: 'Booking not found' });
    }
    
    if (booking.status !== 'pending') {
      return res.status(400).json({ message: 'Only pending bookings can be cancelled' });
    }
    
    booking.status = 'cancelled';
    await booking.save();
    
    res.json({ message: 'Booking cancelled successfully', booking });
  } catch (error) {
    console.error('Error cancelling booking:', error);
    res.status(500).json({ message: 'Error cancelling booking', error: require("../utils/safeError")(error) });
  }
});



module.exports = router;
module.exports.bookingFrom = bookingFrom;
module.exports.pkrRate = pkrRate;
