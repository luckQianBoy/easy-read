const { getDefaultConfig } = require('expo/metro-config');
const path = require('node:path');

const config = getDefaultConfig(__dirname);

const prevResolveRequest = config.resolver.resolveRequest;
config.resolver.resolveRequest = (context, moduleName, platform) => {
  if (platform === 'web') {
    if (moduleName === 'expo-sqlite') {
      return {
        filePath: path.resolve(__dirname, 'src/shims/expo-sqlite.web.ts'),
        type: 'sourceFile',
      };
    }
    if (moduleName === '@shopify/react-native-skia') {
      return {
        filePath: path.resolve(__dirname, 'src/shims/skia.web.ts'),
        type: 'sourceFile',
      };
    }
  }
  if (prevResolveRequest) {
    return prevResolveRequest(context, moduleName, platform);
  }
  return context.resolveRequest(context, moduleName, platform);
};

module.exports = config;
