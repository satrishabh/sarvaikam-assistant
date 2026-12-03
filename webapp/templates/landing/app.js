// Sign-up form: shows a thank-you message (connect it to your email tool later).
document.getElementById("signup").addEventListener("submit", e => {
  e.preventDefault();
  e.target.hidden = true;
  document.getElementById("thanks").hidden = false;
  console.log("New sign-up:", e.target.querySelector("input").value);
});
