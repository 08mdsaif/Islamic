import mongoose from 'mongoose';

const appStateSchema = new mongoose.Schema(
  {
    _id: {
      type: String,
      default: 'global'
    },
    data: {
      type: mongoose.Schema.Types.Mixed,
      default: {}
    }
  },
  { timestamps: true, collection: 'app_state' }
);

export default mongoose.models.AppState || mongoose.model('AppState', appStateSchema);
