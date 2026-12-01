// Sends a push to every phone that turned on reminders when a dose is due today or overdue.
// Same schedule logic as medStatus() in index.html. Runs in Manila time (TZ set in the workflow).
import admin from "firebase-admin";

const APP = "https://meow-w11.github.io/vet-card/";
const DAY = 864e5;
const startOfDay = d => { const x = new Date(d); x.setHours(0, 0, 0, 0); return x; };
const parseYmd = s => { const [y, m, d] = s.split("-").map(Number); return new Date(y, m - 1, d); };

if (!process.env.FIREBASE_SERVICE_ACCOUNT) { console.error("Missing FIREBASE_SERVICE_ACCOUNT secret."); process.exit(1); }
admin.initializeApp({ credential: admin.credential.cert(JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT)) });
const base = admin.firestore().doc("households/main");
const [pets, meds, logs, tokens] = await Promise.all(["vetPets", "vetMeds", "vetLogs", "vetTokens"].map(c => base.collection(c).get()));
const P = Object.fromEntries(pets.docs.map(d => [d.id, d.data()]));
const L = logs.docs.map(d => d.data());

function dueIn(m) {
  const given = L.filter(l => l.medId === m.id && l.status === "given").sort((a, b) => a.at.localeCompare(b.at));
  const n = given.length, ph = m.phases || [{ every: 7, count: 0 }];
  let acc = 0, phase = null;
  for (let i = 0; i < ph.length; i++) { if (!ph[i].count || n + 1 <= acc + ph[i].count) { phase = ph[i]; break; } acc += ph[i].count; }
  if (!phase) return null; // course finished
  const due = n ? new Date(startOfDay(given[n - 1].at).getTime() + phase.every * DAY) : (m.start ? parseYmd(m.start) : startOfDay(new Date()));
  return Math.round((startOfDay(due) - startOfDay(new Date())) / DAY);
}

const due = [];
for (const d of meds.docs) {
  const m = { id: d.id, ...d.data() }, p = P[m.petId];
  if (m.active === false || !p || p.passedOn) continue;
  const diff = dueIn(m);
  if (diff !== null && diff <= 0) due.push({ pet: p.name, med: m.name, dose: m.dose, late: -diff });
}

const test = process.env.TEST === "true";
if (!due.length && !test) { console.log("Nothing due."); process.exit(0); }
if (!tokens.size) { console.log("No phones have reminders turned on."); process.exit(0); }

// "Vermifuge: Sansa, Hidari, Migi" — one line per medicine, overdue cats marked
const byMed = {};
due.forEach(x => (byMed[x.med] ||= []).push(x.pet + (x.late ? ` (${x.late}d late)` : "")));
const lines = Object.entries(byMed).map(([med, cats]) => `${med}: ${cats.join(", ")}`);
const title = !due.length ? "Vet Card reminders work" : due.length === 1 ? `${due[0].pet} is due for ${due[0].med}` : `${due.length} doses due today`;
const body = !due.length ? "This is a test. You'll get one like it when a dose is due." : due.length === 1 ? (due[0].late ? `${due[0].late} day${due[0].late > 1 ? "s" : ""} late` : "Due today") + (due[0].dose ? ` · ${due[0].dose}` : "") : lines.join("\n");

const list = tokens.docs.map(d => d.id);
const res = await admin.messaging().sendEachForMulticast({
  tokens: list,
  webpush: {
    notification: { title, body, icon: APP + "icon-192.png", badge: APP + "icon-192.png", tag: "vetcard-due", renotify: true },
    fcmOptions: { link: APP }
  }
});
console.log(`Sent to ${res.successCount} of ${list.length} phone(s): ${title}`);
// forget phones that uninstalled the app or turned notifications off
await Promise.all(res.responses.map((r, i) => {
  const c = r.error && r.error.code;
  if (c === "messaging/registration-token-not-registered" || c === "messaging/invalid-registration-token") return base.collection("vetTokens").doc(list[i]).delete();
}));
