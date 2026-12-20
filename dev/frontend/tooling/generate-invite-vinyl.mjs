// From dev/frontend:
// npm exec --package=vgpu@0.6.0 -c 'node tooling/generate-invite-vinyl.mjs "$(command -v vgpu)"'
import { realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import sharp from "sharp";

// vgpu belongs to the offline art toolchain, so resolve it from the CLI installation.
const cli = createRequire(realpathSync(process.argv[2]));
const { init, effect, target } = await import(pathToFileURL(cli.resolve("vgpu/node")));
const { prepareShader } = await import(pathToFileURL(cli.resolve("@vgpu/wgsl/prepare")));

const vinyl = prepareShader(`
  @fragment fn fs_main(@location(0) uv: vec2f) -> @location(0) vec4f {
    let p = uv * 2.0 - 1.0;
    let r = length(p);
    let angle = atan2(p.y, p.x);
    let groove = 0.5 + 0.5 * cos(r * 856.0 + 0.4 * sin(3.0 * angle));
    let cut = 0.5 + 0.5 * cos(r * 101.0);
    let axis = cos(angle + 0.98 + 0.11 * sin(r * 9.0));
    let reflection = pow(abs(axis), 11.0) * (0.24 + 0.53 * groove);
    let rim = 0.28 * smoothstep(0.982, 0.994, r);
    let value = 0.061 + 0.044 * groove + 0.019 * cut + reflection + rim;
    return vec4f(value * 0.97, value, value * 1.035, 1.0);
  }
`);

const size = 720;
const gpu = await init();
try {
  const output = target(gpu, { size: [size, size], format: "rgba8unorm" });
  effect(gpu, vinyl).draw(output);
  const pixels = await output.color.read({ mipLevel: 0, region: "all" });
  const filename = fileURLToPath(new URL("../public/brand/invite-vinyl.webp", import.meta.url));
  await sharp(Buffer.from(pixels), { raw: { width: size, height: size, channels: 4 } })
    .webp({ quality: 87 })
    .toFile(filename);
} finally {
  gpu.dispose();
}
