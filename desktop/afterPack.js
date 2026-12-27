const fs = require('node:fs');
const path = require('node:path');
const rceditMod = require('rcedit');
const rcedit = typeof rceditMod === 'function' ? rceditMod : rceditMod.rcedit;

/**
 * Patches the unpacked Windows Electron executable with our custom icon.ico and
 * product metadata without requiring Windows Developer Mode / winCodeSign symlinks.
 */
exports.default = async function afterPack(context) {
  if (context.electronPlatformName !== 'win32') return;
  const iconPath = path.join(context.packager.projectDir, 'build', 'icon.ico');
  if (!fs.existsSync(iconPath)) return;

  const productFilename = `${context.packager.appInfo.productFilename}.exe`;
  const exePath = path.join(context.appOutDir, productFilename);
  if (!fs.existsSync(exePath)) return;

  await rcedit(exePath, {
    icon: iconPath,
    'version-string': {
      ProductName: '闪耀之书',
      FileDescription: '闪耀之书桌面版',
      CompanyName: '闪耀之书',
      OriginalFilename: productFilename,
    },
    'file-version': context.packager.appInfo.version,
    'product-version': context.packager.appInfo.version,
  });
};
