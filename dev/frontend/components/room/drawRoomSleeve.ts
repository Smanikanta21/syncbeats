import { generateCanvas } from "react-qrcode-logo";

const WIDTH = 720;
const ART_HEIGHT = 416;
const LABEL_HEIGHT = 316;
const HEIGHT = ART_HEIGHT + LABEL_HEIGHT;
const PAPER = "#f5f2e9";
const INK = "#191c1a";
const INKS = ["#ff855a", "#bddc78", "#93c8e3", "#e7a5c4", "#e8ba64", "#9dd7c8"];

function loadVinyl(): Promise<HTMLImageElement | null> {
  const vinyl = new Image();
  vinyl.src = "/brand/invite-vinyl.webp";
  return vinyl.decode().then(() => vinyl, () => null);
}

function drawRecord(ctx: CanvasRenderingContext2D, roomId: string, vinyl: HTMLImageElement | null) {
  // Mix the entire code for the ink and lighting. Each character also sets one band.
  const digits = Array.from(roomId, char => /[0-9]/.test(char) ? Number(char) : char.charCodeAt(0) % 10);
  const seed = Array.from(roomId).reduce((hash, char) => (Math.imul(31, hash) + char.charCodeAt(0)) >>> 0, 0);
  const ink = INKS[seed % INKS.length];
  const radius = 326;
  ctx.save();
  ctx.beginPath();
  ctx.rect(0, 0, WIDTH, ART_HEIGHT);
  ctx.clip();
  ctx.fillStyle = ink;
  ctx.fillRect(0, 0, WIDTH, ART_HEIGHT);

  ctx.save();
  ctx.translate(496, 264);
  ctx.rotate((seed % 360) * Math.PI / 180);
  ctx.beginPath();
  ctx.arc(0, 0, radius, 0, 2 * Math.PI);
  ctx.clip();
  ctx.fillStyle = INK;
  ctx.fillRect(-radius, -radius, radius * 2, radius * 2);
  if (vinyl) ctx.drawImage(vinyl, -radius, -radius, radius * 2, radius * 2);
  ctx.strokeStyle = "#c8c8b9";
  ctx.lineWidth = 1.7;
  for (const [index, digit] of digits.entries()) {
    const band = 118 + index * 34 + digit * 2.3;
    ctx.beginPath();
    ctx.arc(0, 0, band, 0, 2 * Math.PI);
    ctx.globalAlpha = 0.43;
    ctx.stroke();
    ctx.beginPath();
    const start = digit * Math.PI / 5;
    ctx.arc(0, 0, band + 4, start, start + 0.25 + digit * 0.07);
    ctx.globalAlpha = 0.85;
    ctx.stroke();
  }
  ctx.restore();

  // A two-ink centre label and spindle keep the record legible even without its texture.
  ctx.fillStyle = ink;
  ctx.beginPath();
  ctx.arc(496, 264, 87, 0, 2 * Math.PI);
  ctx.fill();
  ctx.fillStyle = PAPER;
  ctx.beginPath();
  ctx.arc(496, 264, 87, Math.PI, 2 * Math.PI);
  ctx.fill();
  ctx.textAlign = "center";
  ctx.fillStyle = INK;
  ctx.font = "bold 18px monospace";
  ctx.fillText(roomId, 496, 233);
  ctx.beginPath();
  ctx.arc(496, 264, 8, 0, 2 * Math.PI);
  ctx.fill();
  ctx.textAlign = "left";
  ctx.font = "bold 32px Arial, sans-serif";
  ctx.fillStyle = INK;
  ctx.fillText("SyncBeats", 32, 55);
  ctx.restore();
}

export async function drawRoomSleeve(canvas: HTMLCanvasElement, roomId: string, inviteUrl: string) {
  const [vinyl, qr] = await Promise.all([
    loadVinyl(),
    generateCanvas({ value: inviteUrl, ecLevel: "M", size: 232, quietZone: 34, pixelRatio: 1, bgColor: "#fff", fgColor: "#101310" }),
  ]);
  canvas.width = WIDTH;
  canvas.height = HEIGHT;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas unavailable");
  drawRecord(ctx, roomId, vinyl);
  ctx.save();
  ctx.translate(0, ART_HEIGHT);
  ctx.fillStyle = PAPER;
  ctx.fillRect(0, 0, WIDTH, LABEL_HEIGHT);
  ctx.fillStyle = INK;
  ctx.font = "26px Arial, sans-serif";
  ctx.fillText("Room invite", 32, 93);
  ctx.font = "bold 84px monospace";
  ctx.fillText(roomId, 29, 187, 365);
  ctx.font = "24px Arial, sans-serif";
  ctx.fillText("Scan to join", 32, 241);
  ctx.fillRect(182, 231, 195, 2);
  ctx.beginPath();
  ctx.moveTo(369, 224);
  ctx.lineTo(379, 232);
  ctx.lineTo(369, 240);
  ctx.strokeStyle = INK;
  ctx.lineWidth = 2;
  ctx.stroke();
  ctx.drawImage(qr, WIDTH - qr.width - 12, 8);
  ctx.restore();
}
