// Assemble only public artifacts. Do not copy a demo directory: it can contain private invites.
import { copyFile, mkdir, readFile, writeFile, stat } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { join, resolve } from 'node:path';

const here = fileURLToPath(new URL('.', import.meta.url));
const hash = async file => {
  const sum = createHash('sha256');
  for await (const chunk of createReadStream(file)) sum.update(chunk);
  return sum.digest('hex');
};
export async function stageRelease({app, dmg, archive, output}) {
  const config = JSON.parse(await readFile(join(here, 'tauri.conf.json'), 'utf8'));
  const version = config.version;
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error('Public releases require a stable semver.');
  if (process.arch !== 'arm64') throw new Error('This release channel supports Apple silicon only.');
  const actual = execFileSync('/usr/libexec/PlistBuddy', ['-c', 'Print :CFBundleShortVersionString', join(app, 'Contents/Info.plist')], {encoding:'utf8'}).trim();
  if (actual !== version) throw new Error('App and release configuration versions differ.');
  for (const artifact of [app, dmg]) {
    execFileSync('codesign', ['--verify', '--deep', '--strict', '-R=anchor apple generic and certificate leaf[field.1.2.840.113635.100.6.1.13] exists', artifact], {stdio:'pipe'});
    execFileSync('xcrun', ['stapler', 'validate', artifact], {stdio:'pipe'});
  }
  const signature = (await readFile(`${archive}.sig`, 'utf8')).trim();
  if (!signature) throw new Error('Missing updater signature.');
  const changelog = await readFile(join(here, 'CHANGELOG.md'), 'utf8');
  const notes = changelog.split(`## ${version} `)[1]?.split('\n## ')[0]?.split('\n').slice(1).join('\n').trim();
  if (!notes) throw new Error('Missing release notes.');
  const base = new URL(`./${version}/`, config.plugins.updater.endpoints[0]);
  await mkdir(output); // A previous release staging directory must never be overwritten.
  const files = join(output, 'releases', version);
  await mkdir(files, {recursive:true});
  const archiveName = 'Colophon.app.tar.gz';
  const dmgName = `Colophon-${version}-arm64.dmg`;
  for (const [source, name] of [[archive, archiveName], [`${archive}.sig`, `${archiveName}.sig`], [dmg, dmgName]]) await copyFile(source, join(files, name));
  const manifest = {
    version, notes, pub_date:new Date().toISOString(),
    platforms:{'darwin-aarch64':{signature, url:new URL(archiveName, base).href}},
    downloads:{'darwin-aarch64':{url:new URL(dmgName, base).href, bytes:(await stat(dmg)).size, sha256:await hash(dmg)}},
  };
  await writeFile(join(output, 'releases/latest.json'), JSON.stringify(manifest, null, 2)+'\n');
  for (const name of ['index.html', 'mark.svg']) await copyFile(join(here, '../../deploy/website', name), join(output, name));
  console.log(`Public files: ${output}\nUpload releases/${version}/ first; publish releases/latest.json last.`);
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [app, dmg, archive, output, ...extra] = process.argv.slice(2);
  if (!output || extra.length) throw new Error('Usage: node release.mjs APP.app IMAGE.dmg APP.tar.gz NEW_PUBLIC_DIRECTORY');
  await stageRelease({app, dmg, archive, output});
}
