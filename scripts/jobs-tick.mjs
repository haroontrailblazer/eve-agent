const url = process.argv[2] || "http://localhost:3000/jobs/tick";
const response = await fetch(url, {
  method: "POST",
  headers: { "Content-Type": "application/json", "x-harpy-dev-tick": "1" },
  body: "{}",
});
console.log(response.status, await response.text());
