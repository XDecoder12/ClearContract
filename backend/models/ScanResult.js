import mongoose from 'mongoose';

const scanResultSchema = new mongoose.Schema({
  userId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true
  },
  sourceUrl: String,
  darkPatternsFound: [{
    category: String,
    explanation: String,
    severity: {
      type: String,
      enum: ['LOW', 'MEDIUM', 'HIGH']
    },
    evidence: String
  }],
  overallRiskLevel: {
    type: String,
    enum: ['LOW', 'MEDIUM', 'HIGH']
  },
  aiSummary: String,
  scannedAt: {
    type: Date,
    default: Date.now
  }
});

scanResultSchema.index({ userId: 1, scannedAt: -1, _id: -1 });

export default mongoose.model('ScanResult', scanResultSchema);
