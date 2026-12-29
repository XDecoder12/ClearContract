import { sourceOrigin } from '../services/sourceOrigin.js';
import mongoose from 'mongoose';
import express from 'express';
import ScanResult from '../models/ScanResult.js';
import authenticateToken from '../middleware/auth.js';

const router = express.Router();

router.get('/', authenticateToken, async (req, res) => {
  try {
    const filter = { userId: req.user.userId };
    const { cursor } = req.query;
    if (cursor !== undefined) {
      const match = typeof cursor === 'string' &&
        /^(\d{1,15}):([a-f0-9]{24})$/.exec(cursor);
      if (!match) {
        return res.status(400).json({ error: 'Invalid history cursor.' });
      }
      // Use the ID to break timestamp ties, even if the last row was deleted.
      const scannedAt = new Date(Number(match[1]));
      filter.$or = [
        { scannedAt: { $lt: scannedAt } },
        { scannedAt, _id: { $lt: match[2] } }
      ];
    }

    const limit = 50;
    const scans = await ScanResult.find(filter)
      .select('_id sourceUrl aiSummary overallRiskLevel darkPatternsFound scannedAt')
      .sort({ scannedAt: -1, _id: -1 })
      .limit(limit + 1)
      .lean();

    const hasMore = scans.length > limit;
    if (hasMore) scans.pop();
    const last = scans.at(-1);
    res.status(200).json({
      success: true,
      scans: scans.map(scan => ({ ...scan, sourceUrl: sourceOrigin(scan.sourceUrl) })),
      nextCursor: hasMore ? `${last.scannedAt.getTime()}:${last._id}` : null
    });
  } catch (error) {
    console.error('Scan History Error:', error);

    res.status(500).json({
      error: 'Failed to retrieve scan history.'
    });
  }
});

router.delete('/:id', authenticateToken, async (req, res) => {
  try {
    const scanId = req.params.id;

    if (!mongoose.Types.ObjectId.isValid(scanId)) {
      return res.status(400).json({
        error: 'Invalid scan ID.'
      });
    }

    const deletedScan = await ScanResult.findOneAndDelete({
      _id: scanId,
      userId: req.user.userId
    });

    if (!deletedScan) {
      return res.status(404).json({
        error: 'Scan not found.'
      });
    }

    return res.status(200).json({
      success: true,
      message: 'Scan deleted successfully.'
    });
  } catch (error) {
    console.error('Delete Scan Error:', error);

    return res.status(500).json({
      error: 'Failed to delete scan.'
    });
  }
});

export default router;