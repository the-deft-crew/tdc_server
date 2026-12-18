// services/shopifyReview.js
// The shared account Shopify's app reviewers sign in with (review 149610) and the brands it connects stores to.
//
// One brand can link only one store, so the review account never links a store itself. When it confirms a
// connection, the store goes to that store's own review brand, "tdc Review Brand (<store>)", with the email
// shopify-review+<store>@gettdc.pk. Any number of reviewers can connect any number of test stores, and a store that
// uninstalls and reinstalls the app gets the same review brand back (routes/shopifyLink.js).
//
// Review brands are approved, verified and active, with a random password nobody knows: nobody signs in as one.
//   SHOPIFY_REVIEW_EMAIL   the review account's email (default shopify-review@gettdc.pk)
const { randomBytes } = require("node:crypto");
const bcrypt = require("bcryptjs");

const DEFAULT_EMAIL = "shopify-review@gettdc.pk";
const SHOP_SUFFIX = ".myshopify.com";
const shopPattern = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.myshopify\.com$/;

class ReviewAccountError extends Error {
  constructor(message) {
    super(message);
    this.status = 409;
  }
}

const normalize = (email) => String(email || "").trim().toLowerCase();

function reviewEmail() {
  const configured = normalize(process.env.SHOPIFY_REVIEW_EMAIL);
  return /^[^\s@+]+@[^\s@]+$/.test(configured) ? configured : DEFAULT_EMAIL;
}

const isReviewEmail = (email) => normalize(email) === reviewEmail();

// the review account itself (not one of its per-store brands)
const isReviewAccount = (user) => Boolean(user) && user.role === "brand" && isReviewEmail(user.email);

function storeOf(shop) {
  if (!shopPattern.test(shop || "")) throw new ReviewAccountError("Invalid Shopify shop.");
  return shop.slice(0, -SHOP_SUFFIX.length);
}

// shopify-review+<store>@gettdc.pk
function brandEmailFor(shop) {
  const [local, domain] = reviewEmail().split("@");
  return `${local}+${storeOf(shop)}@${domain}`;
}

/** The review brand for this shop, created on first use. Throws ReviewAccountError if its email is not a brand. */
async function brandFor(shop) {
  const User = require("../models/User");
  const email = brandEmailFor(shop);
  const name = `tdc Review Brand (${storeOf(shop)})`;
  let brand = await User.findOne({ email }).select("role brandName name email").lean();
  if (!brand) {
    try {
      const created = await User.create({
        email,
        name,
        brandName: name,
        role: "brand",
        password: await bcrypt.hash(randomBytes(32).toString("hex"), 10), // unusable: nobody knows it
        emailVerified: true,
        brandApprovalStatus: "approved",
        brandApprovedAt: new Date(),
        accountStatus: "active",
        isBlocked: false,
        shopifyStoreUrl: "",
      });
      brand = { _id: created._id, role: created.role, brandName: created.brandName, name: created.name, email: created.email };
    } catch (error) {
      if (error.code !== 11000) throw error;
      // two confirmations raced to create it: use the one that won
      brand = await User.findOne({ email }).select("role brandName name email").lean();
      if (!brand) throw error;
    }
  }
  if (brand.role !== "brand") {
    throw new ReviewAccountError("The review brand for this store can't be used. Contact tdc support.");
  }
  return brand;
}

module.exports = { reviewEmail, isReviewEmail, isReviewAccount, brandEmailFor, brandFor, ReviewAccountError, DEFAULT_EMAIL };
