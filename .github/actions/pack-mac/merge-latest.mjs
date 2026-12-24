// Packing writes one latest-mac.yml per chip, while the updater in Deplao reads a single one and takes the file of its own
// chip from the list. Joins latest-mac-arm64.yml and latest-mac-x64.yml of the current folder into latest-mac.yml.
import fs from 'node:fs';

const [chipM, intel] = ['arm64', 'x64'].map((chip) => {
  const text = fs.readFileSync(`latest-mac-${chip}.yml`, 'utf8');
  return { text, files: /^files:\n((?: .*\n)+)/m.exec(text)[1] };
});
fs.writeFileSync('latest-mac.yml', chipM.text.replace(chipM.files, () => chipM.files + intel.files));
