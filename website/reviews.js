// reviews.js: the reviews page. Shows approved reviews and sends new ones.
document.documentElement.classList.add("js");

const list = document.getElementById("reviews-list");
const score = document.getElementById("reviews-score");
const average = document.getElementById("reviews-average");
const count = document.getElementById("reviews-count");
const form = document.getElementById("review-form");
const sendButton = document.getElementById("review-send");
const status = document.getElementById("review-status");

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

// Count an action in GoatCounter, if it's switched on and not blocked
function track(name) {
  try {
    if (window.goatcounter && window.goatcounter.count) window.goatcounter.count({ path: name, title: name, event: true });
  } catch (err) {
    // counting must never break the page
  }
}

function stars(rating) {
  const box = el("p", "stars");
  box.setAttribute("aria-label", `${rating} out of 5 stars`);
  for (let i = 1; i <= 5; i++) {
    const star = el("span", i <= rating ? "star on" : "star", "★");
    star.setAttribute("aria-hidden", "true");
    box.append(star);
  }
  return box;
}

function formatDate(iso) {
  const date = new Date(iso + "T00:00:00Z");
  return Number.isNaN(date.getTime()) ? "" : date.toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" });
}

async function loadReviews() {
  try {
    const response = await fetch("/api/reviews");
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "Reviews couldn't be loaded.");
    list.replaceChildren();
    if (!data.reviews.length) {
      list.append(el("p", "reviews-empty", "No reviews yet. Plan a trip and be the first to say how it went."));
      return;
    }
    score.hidden = false;
    average.textContent = `${data.average.toFixed(1)} / 5`;
    count.textContent = `from ${data.count} review${data.count === 1 ? "" : "s"}`;
    data.reviews.forEach((review) => {
      const item = el("article", "review");
      item.append(stars(review.rating), el("p", "review-text", review.text));
      const by = el("p", "review-by");
      const who = review.name || "A traveller";
      by.textContent = review.place ? `${who}, planned ${review.place}` : who;
      const when = formatDate(review.date);
      if (when) {
        const time = el("time", "review-date", when);
        time.dateTime = review.date;
        item.append(by, time);
      } else {
        item.append(by);
      }
      list.append(item);
    });
  } catch (err) {
    list.replaceChildren(el("p", "hint", err.message || "Reviews couldn't be loaded. Please try again later."));
  }
}

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  const rating = form.querySelector('input[name="rating"]:checked');
  const text = form.text.value.trim();
  status.classList.remove("error");
  if (!rating) return showError("Please choose a rating from 1 to 5 stars.");
  if (text.length < 10) return showError("Please write at least 10 characters.");

  sendButton.disabled = true;
  status.textContent = "Sending…";
  try {
    const response = await fetch("/api/reviews", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        rating: Number(rating.value),
        text,
        name: form.name.value.trim(),
        place: form.place.value.trim(),
        website: form.website.value,
      }),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || "Your review couldn't be sent. Please try again.");
    form.reset();
    status.textContent = "Thank you! Your review will appear here once it's approved.";
    track("review-sent");
  } catch (err) {
    showError(err.message);
  } finally {
    sendButton.disabled = false;
  }
});

function showError(message) {
  status.textContent = message;
  status.classList.add("error");
}

// Mobile nav
const navToggle = document.querySelector(".nav-toggle");
const navLinks = document.getElementById("nav-links");
navToggle.addEventListener("click", () => {
  const open = navLinks.classList.toggle("open");
  navToggle.setAttribute("aria-expanded", String(open));
});

document.getElementById("year").textContent = new Date().getFullYear();
loadReviews();
