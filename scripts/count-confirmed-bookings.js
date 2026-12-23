// scripts/count-confirmed-bookings.js
// READ ONLY (fix/security-hotfix, H1). Until this fix a student could create a booking that was already "confirmed"
// (the app's body was saved as is). This counts the confirmed bookings that have no approval record: no confirmedAt
// (set by PUT /api/admin/bookings/:id from this fix on) and no "Booking Update: CONFIRMED" notification to the student
// (what that admin route has always sent). Also (H2): how many brands with a Shopify store have their own webhook
// secret, since POST /api/webhooks/shopify/confirm now refuses (401) a brand without one: no fallback to the app-wide
// secret. Counts only: never ids, names, e-mails, shops, secrets or amounts. Never writes.
//   railway run node scripts/count-confirmed-bookings.js
const mongoose = require("mongoose");

/** models: { User } → { brandsWithShop, withOwnSecret, withoutOwnSecret } (only whether a secret is set, never it) */
async function countShopifySecrets({ User }) {
  const brands = (await User.find({ role: "brand", shopifyStoreUrl: { $exists: true, $nin: [null, ""] } }).select("+shopifyWebhookSecret shopifyStoreUrl").lean())
    .filter((b) => typeof b.shopifyStoreUrl === "string" && b.shopifyStoreUrl.trim());
  const withOwn = brands.filter((b) => typeof b.shopifyWebhookSecret === "string" && b.shopifyWebhookSecret.length > 0).length;
  return { brandsWithShop: brands.length, withOwnSecret: withOwn, withoutOwnSecret: brands.length - withOwn };
}

/** models: { Booking, Notification } → { confirmed, withRecord, withoutRecord, withoutRecordByMonth } */
async function count({ Booking, Notification }) {
  const confirmed = await Booking.find({ status: "confirmed" }).select("_id userId confirmedAt createdAt").lean();
  const links = confirmed.map((b) => `/my-bookings/${b._id}`);
  const notified = new Set((await Notification.find({ link: { $in: links }, title: /CONFIRMED/i }).select("link").lean()).map((n) => n.link));
  const without = confirmed.filter((b) => !b.confirmedAt && !notified.has(`/my-bookings/${b._id}`));
  const byMonth = {};
  for (const b of without) { const m = b.createdAt ? new Date(b.createdAt).toISOString().slice(0, 7) : "unknown"; byMonth[m] = (byMonth[m] || 0) + 1; }
  return { confirmed: confirmed.length, withRecord: confirmed.length - without.length, withoutRecord: without.length, withoutRecordByMonth: byMonth };
}

async function main() {
  require("dotenv").config();
  if (!process.env.MONGO_URI) { console.error("Refusing to run: MONGO_URI is not set."); process.exit(1); }
  const where = (() => { try { const u = new URL(process.env.MONGO_URI); return `${u.hostname}${u.pathname}`; } catch { return "(unreadable MONGO_URI)"; } })();
  console.log(`database: ${where} (read only)`);
  await mongoose.connect(process.env.MONGO_URI);
  try {
    const r = await count({ Booking: require("../models/Booking"), Notification: require("../models/Notification") });
    console.log(`confirmed bookings: ${r.confirmed}`);
    console.log(`  with an approval record (admin confirmation or its notification): ${r.withRecord}`);
    console.log(`  WITHOUT an approval record: ${r.withoutRecord}`);
    for (const [m, n] of Object.entries(r.withoutRecordByMonth).sort()) console.log(`    created ${m}: ${n}`);
    const s = await countShopifySecrets({ User: require("../models/User") });
    console.log(`brands with a Shopify store: ${s.brandsWithShop}`);
    console.log(`  with their own webhook secret: ${s.withOwnSecret}`);
    console.log(`  WITHOUT one (their /api/webhooks/shopify/confirm calls now get 401): ${s.withoutOwnSecret}`);
  } finally {
    await mongoose.disconnect();
  }
}

if (require.main === module) main().catch((e) => { console.error("failed:", e.name || "Error"); process.exit(1); });
module.exports = { count, countShopifySecrets };
