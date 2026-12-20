'use strict';
// Everything the bot says to customers, in one place, so the tone can be changed without touching any logic.
// (The product answer itself - price, stock - is written by buildProductReply in products.js.)

const PROFILE_URL = process.env.IG_PROFILE_URL || 'https://www.instagram.com/nadhi.couture';

// Instagram caps button titles at 20 characters.
const BUTTON_FOLLOW = 'Follow Nadhi Couture';
const BUTTON_FOLLOWING = "I'm following ✓";

// Public reply under the customer's comment (fixed wording chosen by the owner).
const PUBLIC_COMMENT_REPLY = 'Thank you! Follow us and check your DM for details 💛';

function hi(name) {
  const n = name && String(name).trim() ? ` ${String(name).trim().slice(0, 40)}` : '';
  return `Hi${n}!`;
}

function gateText(name) {
  return (
    `${hi(name)} Thank you for your interest in Nadhi Couture 💛 We'd love to share the details with you. ` +
    `Please follow our page, then tap "I'm following" and we'll send them right over.`
  );
}

function notFollowingYetText() {
  return "Thank you! We can't see the follow just yet. Please follow our page and tap the button again 😊";
}

module.exports = {
  PROFILE_URL, BUTTON_FOLLOW, BUTTON_FOLLOWING, PUBLIC_COMMENT_REPLY, gateText, notFollowingYetText,
};
