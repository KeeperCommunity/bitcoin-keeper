// Generate a disposable native host. Never install or link these dependencies in Keeper.
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const source = import.meta.dirname;
const target = resolve(process.argv[2] || '../AskKeeperLab');
const root = execFileSync('git', ['rev-parse', '--show-toplevel'], {
  cwd: source,
  encoding: 'utf8',
}).trim();
if (target === root || target.startsWith(root + '/'))
  throw Error('Choose a new directory outside Keeper');
mkdirSync(target);
process.chdir(target);
const archive = execFileSync(
  'npm',
  ['pack', '--silent', '@react-native-community/template@0.83.9'],
  { encoding: 'utf8' }
).trim();
execFileSync('tar', ['-xzf', archive, '--strip-components=2', 'package/template']);
copyFileSync('ios/_xcode.env', 'ios/.xcode.env');
const pkg = JSON.parse(readFileSync('package.json', 'utf8'));
pkg.name = 'ask-keeper-lab';
Object.assign(pkg.dependencies, {
  'llama.rn': '0.13.1',
  '@dr.pogodin/react-native-fs': '2.40.4',
  '@react-native-clipboard/clipboard': '1.16.2',
  'react-native-safe-area-context': '5.7.0',
});
pkg.devDependencies.tsx = '4.20.6';
pkg.devDependencies['@types/node'] = '22.15.30';
pkg.scripts = {
  test: 'tsx --test *.check.ts && jest --runInBand --testRegex ui.check.js$',
  check: 'tsc --noEmit',
};
writeFileSync('package.json', JSON.stringify(pkg, null, 2));
writeFileSync(
  'tsconfig.json',
  JSON.stringify({
    extends: '@react-native/typescript-config',
    compilerOptions: { types: ['node'], customConditions: [], checkJs: true },
    include: ['*.ts', '*.tsx', 'native.js'],
  })
);
function patch(path, from, to) {
  const before = readFileSync(path, 'utf8');
  const after = before.replaceAll(from, to);
  if (before === after) throw Error('Unexpected template in ' + path);
  writeFileSync(path, after);
}

patch('android/build.gradle', '36.0.0', '35.0.0');
patch('android/build.gradle', 'minSdkVersion = 24', 'minSdkVersion = 26');
patch('android/gradle.properties', 'armeabi-v7a,arm64-v8a,x86,x86_64', 'arm64-v8a,x86_64');
patch(
  'android/app/build.gradle',
  'applicationId "com.helloworld"',
  'applicationId "org.example.askkeeperlab"'
);
patch('android/app/build.gradle', 'react {', 'react {\n    debuggableVariants = []');
patch(
  'android/app/src/main/java/com/helloworld/MainApplication.kt',
  'context = applicationContext,',
  'context = applicationContext,\n      useDevSupport = false,'
);
patch(
  'android/app/src/main/AndroidManifest.xml',
  '<uses-permission android:name="android.permission.INTERNET" />',
  ['INTERNET', 'WRITE_EXTERNAL_STORAGE']
    .map(
      (name) =>
        '<uses-permission xmlns:tools="http://schemas.android.com/tools" android:name="android.permission.' +
        name +
        '" tools:node="remove" />'
    )
    .join('\n')
);
// Launch the lab locally with embedded JS and without an iOS dev server.
patch(
  'ios/HelloWorld.xcodeproj/xcshareddata/xcschemes/HelloWorld.xcscheme',
  '<LaunchAction\n      buildConfiguration = "Debug"',
  '<LaunchAction\n      buildConfiguration = "Release"'
);
patch(
  'ios/HelloWorld/AppDelegate.swift',
  /#if DEBUG[^]*?#endif/g,
  '    Bundle.main.url(forResource: "main", withExtension: "jsbundle")'
);
patch(
  'ios/HelloWorld.xcodeproj/project.pbxproj',
  'org.reactjs.native.example.$(PRODUCT_NAME:rfc1034identifier)',
  'org.example.askkeeperlab'
);
patch(
  'ios/HelloWorld/Info.plist',
  '<key>CFBundleDisplayName</key>',
  '<key>UIFileSharingEnabled</key><true/>\n\t<key>CFBundleDisplayName</key>'
);
for (const path of ['ios/HelloWorld/Info.plist', 'android/app/src/main/res/values/strings.xml']) {
  patch(path, 'Hello App Display Name', 'Ask Keeper Lab');
}
for (const file of readdirSync(source).filter(
  (name) => name === 'ui.check.js' || name === 'native.js' || /\.tsx?$/.test(name)
)) {
  copyFileSync(resolve(source, file), file);
}
console.log('Created', target);
