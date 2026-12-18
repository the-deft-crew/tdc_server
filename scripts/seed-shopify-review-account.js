// scripts/seed-shopify-review-account.js
// Creates or resets the TDC brand account that Shopify's app reviewers use to connect a test store.
//
//   REVIEW_ACCOUNT_PASSWORD='<strong password>' node scripts/seed-shopify-review-account.js
//
// Needs MONGO_URI (read from .env like the server). Safe to run any number of times. Each run leaves:
//   - user shopify-review@gettdc.pk (SHOPIFY_REVIEW_EMAIL) with the given password, email verified, active, not
//     blocked. Brand accounts have no 2FA; the admin-only sign-in code never applies to role "brand". Wrong passwords
//     never lock this email (services/loginGuard.js counts it by IP only).
//   - that user is the brand "tdc Review Brand", approved, so it may sign in to the connect page
//     (routes/shopifyLink.js authorizedBrand).
//   - the review account itself linked to no store: no User.shopifyStoreUrl and no live BrandStoreConnection.
// No re-run is needed between reviews: the review account never links a store itself. Each store a reviewer connects
// goes to its own brand, "tdc Review Brand (<store>)" (services/shopifyReview.js), created on first use and reused
// when that store uninstalls and reconnects. Run this once to set the account up, or to change its password.
// It never prints the password or hash.
require("dotenv").config();
const bcrypt = require("bcryptjs");
const mongoose = require("mongoose");
const User = require("../models/User");
const Ticket = require("../models/ShopifyLinkTicket");
const BrandStoreConnection = require("../models/BrandStoreConnection");
const { reviewEmail } = require("../services/shopifyReview");

const EMAIL = reviewEmail();
const BRAND_NAME = "tdc Review Brand";

async function main() {
  const password = process.env.REVIEW_ACCOUNT_PASSWORD || "";
  if (password.length < 12) {
    throw new Error("Set REVIEW_ACCOUNT_PASSWORD to the reviewer password (at least 12 characters).");
  }
  if (!process.env.MONGO_URI) throw new Error("Set MONGO_URI.");

  await mongoose.connect(process.env.MONGO_URI, { serverSelectionTimeoutMS: 10000 });

  let user = await User.findOne({ email: EMAIL }).select("+password");
  const created = !user;
  if (user && user.role !== "brand") {
    // never turn a student, admin or other account into a brand by accident
    throw new Error(`${EMAIL} exists with role "${user.role}". Fix or remove it by hand, then run again.`);
  }
  if (!user) user = new User({ email: EMAIL, role: "brand" });

  // keep the existing hash when the password didn't change, so re-runs don't rewrite it
  const samePassword = !created && user.password && (await bcrypt.compare(password, user.password));
  if (!samePassword) user.password = await bcrypt.hash(password, 10);

  const previousShop = user.shopifyStoreUrl || "";
  user.set({
    name: BRAND_NAME,
    brandName: BRAND_NAME,
    role: "brand",
    emailVerified: true,
    brandApprovalStatus: "approved",
    brandApprovedAt: user.brandApprovedAt || new Date(),
    brandApprovalNote: "",
    accountStatus: "active",
    suspensionReason: "",
    suspensionExpiry: undefined,
    isBlocked: false,
    adminAccess: undefined,
    // the review account never keeps a store (one linked before per-store review brands is removed)
    shopifyStoreUrl: "",
    shopifyAccessToken: "",
    platform: "none",
  });
  await user.save();

  // its store connection too: a live one makes storeConnect.linkShopify answer 409 for any other shop
  const connections = await BrandStoreConnection.updateMany(
    { brand: user._id, status: { $ne: "disconnected" } },
    { $set: { status: "disconnected", disconnectedAt: new Date(), disconnectedBy: "admin", lastError: "" }, $unset: { apiKey: "" } },
  );

  // half-finished connections bound to this brand from an earlier review can no longer be completed
  const { deletedCount } = await Ticket.deleteMany({ brandId: user._id, redeemedAt: { $exists: false } });

  console.log(`${created ? "Created" : "Updated"} ${EMAIL} (brand "${BRAND_NAME}", id ${user._id})`);
  console.log(`  password: ${samePassword ? "unchanged" : "set from REVIEW_ACCOUNT_PASSWORD"}`);
  console.log(`  email verified, approved, active, no 2FA`);
  console.log(`  Shopify store: ${previousShop ? `unlinked (was ${previousShop})` : "none linked"}`);
  if (connections.modifiedCount) console.log(`  disconnected ${connections.modifiedCount} store connection(s) of the review account`);
  console.log(`  each reviewer's store connects to its own "${BRAND_NAME} (<store>)": no re-run needed between reviews`);
  if (deletedCount) console.log(`  removed ${deletedCount} unfinished connection link(s)`);
}

main()
  .then(() => mongoose.disconnect())
  .catch(async (err) => {
    console.error("Seed failed:", err.message);
    await mongoose.disconnect().catch(() => {});
    process.exit(1);
  });
