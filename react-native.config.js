const path = require('path');

// CLI 15 misses Java packages that extend BaseReactPackage.
const randomValuesAndroid = path.join(
  path.dirname(require.resolve('react-native-get-random-values/package.json')),
  'android'
);

module.exports = {
  dependencies: {
    'react-native-get-random-values': {
      platforms: {
        android: {
          sourceDir: randomValuesAndroid,
          packageImportPath: 'import org.linusu.RNGetRandomValuesPackage;',
          packageInstance: 'new RNGetRandomValuesPackage()',
          libraryName: 'RNGetRandomValuesSpec',
          componentDescriptors: [],
          cmakeListsPath: path.join(
            randomValuesAndroid,
            'build/generated/source/codegen/jni/CMakeLists.txt'
          ),
        },
      },
    },
  },
  project: {
    ios: {},
    android: {}, // grouped into "project"
  },
  assets: ['./src/assets/fonts'],
};
