/* global __dirname */
// app.json stays the single place for settings. This file only adds Firebase
// for Android push notifications, when google-services.json is in the project
// folder at build time (CI writes it from a GitHub secret; it is not in the
// repo). Without the file the Android app builds and runs the same, with
// notifications off. Nothing here changes the iPhone app.
const fs = require('fs');
const path = require('path');

module.exports = ({ config }) => {
  const file = './google-services.json';
  if (!fs.existsSync(path.join(__dirname, file))) return config;
  return {
    ...config,
    android: { ...config.android, googleServicesFile: file },
    extra: { ...config.extra, androidPush: true },
  };
};
