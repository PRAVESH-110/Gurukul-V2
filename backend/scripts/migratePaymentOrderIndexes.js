require('dotenv').config();

const mongoose = require('mongoose');

const ensureUniqueSparseIndex = async (collection, field) => {
  const indexes = await collection.indexes();
  const existing = indexes.find(
    (index) => Object.keys(index.key).length === 1 && index.key[field] === 1,
  );

  if (existing?.unique && existing?.sparse) return;
  if (existing) await collection.dropIndex(existing.name);

  await collection.createIndex({ [field]: 1 }, { unique: true, sparse: true, name: `${field}_1` });
};

const migrate = async () => {
  if (!process.env.MONGODB_URI) throw new Error('MONGODB_URI is not configured');
  await mongoose.connect(process.env.MONGODB_URI);

  const db = mongoose.connection.db;
  const collectionName = 'payments';
  const collectionExists = await db.listCollections({ name: collectionName }).hasNext();
  if (!collectionExists) await db.createCollection(collectionName);
  const payments = db.collection(collectionName);

  // Older deployments required orderId for every payment. Order intents now
  // exist before Razorpay returns an ID, so this index must ignore missing IDs.
  await ensureUniqueSparseIndex(payments, 'orderId');
  await ensureUniqueSparseIndex(payments, 'receipt');
  await ensureUniqueSparseIndex(payments, 'activeOrderKey');
  await payments.updateMany(
    { paymentId: { $exists: true, $eq: null } },
    { $unset: { paymentId: 1 } },
  );
  await ensureUniqueSparseIndex(payments, 'paymentId');
  console.log('Payment order indexes are ready.');
};

migrate()
  .catch((error) => {
    console.error('Payment order index migration failed:', error.message);
    process.exitCode = 1;
  })
  .finally(async () => {
    await mongoose.disconnect();
  });
