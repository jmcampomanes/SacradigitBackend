/**
 * Builds the Lambda layer viewCertificate needs: sharp (native, linux x64) plus
 * DejaVu Sans, because a Lambda has no fonts and the watermark is text.
 *
 *   node amplify/scripts/build-sharp-layer.mjs
 *
 * Writes amplify/layers/sharp/ (git-ignored):
 *   nodejs/node_modules/sharp...     -> /opt/nodejs/node_modules (on Node's module path)
 *   fonts/fonts.conf + DejaVu*.ttf   -> /opt/fonts (backend.ts sets FONTCONFIG_PATH)
 * backend.ts attaches it when the folder exists. Without it the function still
 * deploys, and answers "not available yet" instead of crashing.
 * Run it before `npx ampx sandbox` and in the Amplify build (preBuild) before the backend deploys.
 */
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', 'layers', 'sharp');
const nodejs = join(root, 'nodejs');
const fonts = join(root, 'fonts');
rmSync(root, { recursive: true, force: true });
mkdirSync(nodejs, { recursive: true });
mkdirSync(fonts, { recursive: true });

const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
const run = (cwd, ...args) => execFileSync(npm, args, { cwd, stdio: 'inherit', shell: process.platform === 'win32' });

writeFileSync(join(nodejs, 'package.json'), JSON.stringify({ name: 'sharp-layer', private: true }));
run(nodejs, 'install', '--omit=dev', '--os=linux', '--cpu=x64', '--libc=glibc', 'sharp');

const fontPkg = join(root, 'fontsrc');
mkdirSync(fontPkg, { recursive: true });
writeFileSync(join(fontPkg, 'package.json'), JSON.stringify({ name: 'font-src', private: true }));
run(fontPkg, 'install', '--omit=dev', 'dejavu-fonts-ttf');
for (const f of ['DejaVuSans.ttf', 'DejaVuSans-Bold.ttf']) {
  const from = join(fontPkg, 'node_modules', 'dejavu-fonts-ttf', 'ttf', f);
  if (!existsSync(from)) throw new Error(`Font not found in dejavu-fonts-ttf: ${f}`);
  cpSync(from, join(fonts, f));
}
rmSync(fontPkg, { recursive: true, force: true });

writeFileSync(join(fonts, 'fonts.conf'), `<?xml version="1.0"?>
<!DOCTYPE fontconfig SYSTEM "fonts.dtd">
<fontconfig>
  <dir>/opt/fonts</dir>
  <cachedir>/tmp/fontconfig</cachedir>
</fontconfig>
`);
console.log(`Layer ready at ${root}`);
