const projects = require('./projects');
const path = require('path');
const webpack = require('webpack');
const HtmlWebpackPlugin = require('html-webpack-plugin');
const { GenerateSW } = require('workbox-webpack-plugin');
const {
  buildCentralSignIn,
  buildCentralLoginOnly,
  buildFirebaseAuth,
  buildFunctionsOrigin,
} = require('./tasks/generateServerConfig');

const projectName = process.env.npm_config_project || 'lszt';

const projectConf = projects.load(projectName);

const envName = process.env.ENV === 'production' ? 'production' : 'test';
const env = projectConf.environments[envName];

const { environments, ...projectConfWithoutEnvironments } = projectConf;
const mergedConf = { ...projectConfWithoutEnvironments, ...env };

// The app reads centralLoginOnly from __CONF__ and gets firebaseAuth there,
// always as a boolean like the functions' config; a flag without what it
// needs (tasks/generateServerConfig.js) fails the build. firebaseAuth is
// also __FIREBASE_AUTH__, which src/util/firebase.ts tests so that a build
// of session mode (false) holds no Firebase Authentication.
buildCentralLoginOnly(projectName, envName, mergedConf);
const firebaseAuth = buildFirebaseAuth(projectName, envName, mergedConf);
// Where the app calls the Cloud Functions (src/util/functionsUrl.ts):
// today's europe-west1 origin of the project, or for an emulator-only
// demo-* project the functions emulator on this machine; any other
// functionsOrigin fails the build.
const functionsOrigin = buildFunctionsOrigin(projectName, envName, mergedConf);

const globals = {
  __DEV__: process.env.DEV || false,
  __CONF__: projects.packinize({ ...mergedConf, firebaseAuth }),
  __FIREBASE_AUTH__: JSON.stringify(firebaseAuth),
  __THEME__: JSON.stringify(projectConf.theme),
  __FIREBASE_PROJECT_ID__: JSON.stringify(env.firebaseProjectId),
  __FIREBASE_API_KEY__: JSON.stringify(env.firebaseApiKey),
  __FUNCTIONS_ORIGIN__: JSON.stringify(functionsOrigin),
  __LANDING_FEES_STRATEGY__: JSON.stringify(projectConf.aerodrome.landingFeesStrategy),
  __LANDING_FEES__: JSON.stringify(projectConf.aerodrome.landingFees),
  __GO_AROUND_FEES__: JSON.stringify(projectConf.aerodrome.goAroundFees),
  // The silent sign-in through the central login, as the functions get it
  // (tasks/generateServerConfig.js); null where the environment has none.
  __CENTRAL_SIGN_IN__: JSON.stringify(buildCentralSignIn(projectName, envName, mergedConf))
};

module.exports = {
  mode: process.env.ENV === 'production' ? 'production' : 'development',
  entry: [
    '@babel/polyfill',
    path.resolve(__dirname, './src/app.tsx'),
    path.resolve(__dirname, './theme/' + projectConf.theme)
  ],
  output: {
    path: path.resolve(__dirname, './build'),
    filename: 'bundle.[contenthash].js',
    // Lazily loaded chunks get their own prefix so the service worker can keep
    // them out of the precache (see GenerateSW below).
    chunkFilename: 'chunk.[contenthash].js',
    clean: true,
  },
  // The app for every path, as Firebase Hosting serves it, so that short
  // links such as /ppr work in development too (src/util/shortLink.ts)
  devServer: {
    historyApiFallback: true,
  },
  resolve: {
    fallback: {
      "stream": require.resolve("stream-browserify"),
      "util": require.resolve("util/"),
      "path": false,
      "fs": false
    },
    extensions: ['.ts', '.tsx', '.js', '.jsx', '.json']
  },
  module: {
    rules: [
      {
        test: /\.m?js/,
        resolve: {
          fullySpecified: false,
        },
      },
      {
        test: /\.[jt]sx?$/,
        exclude: /node_modules\/(?!(idb|@firebase)\/).*/,
        use: {
          loader: 'babel-loader',
        }
      },
      {
        test: /\.s?css$/,
        use: ['style-loader', 'css-loader'],
      },
      {
        test: /\.(png|jpg|jpeg|gif|svg|woff|woff2)$/,
        type: 'asset',
        parser: {
          dataUrlCondition: {
            maxSize: 10000 // Inline images < 10kb
          }
        }
      },
      {
        test: /\.(eot|ttf|wav|mp3)$/,
        type: 'asset/resource',
      }
    ],
  },
  plugins: [
    new webpack.ProvidePlugin({
      process: 'process/browser', // Injects the process polyfill
    }),
    new webpack.DefinePlugin(globals),
    new HtmlWebpackPlugin({
      template: path.resolve(__dirname, './index.html'),
      filename: 'index.html',
      inject: 'body',
      title: projectConf.title,
      themeColor: projectConf.themeColor || '#ffffff',
      shortName: projectConf.shortName || projectConf.title,
    }),
    ...(!process.env.DEV ? [
      new GenerateSW({
        clientsClaim: true,
        skipWaiting: true,
        // Lazily loaded chunks are fetched on demand; precaching them would
        // make every user download code they may never run.
        exclude: [/\.map$/, /index\.html$/, /^chunk\./],
        runtimeCaching: [{
          // Not the login's answer to the silent sign-in: its URL holds the
          // authorization code (src/util/centralSignIn.ts, CALLBACK_PATH),
          // and the cache keys pages by their full URL. The function is
          // copied into the service worker as source, so no constants.
          urlPattern: ({request, url}) => request.mode === 'navigate'
            && url.pathname !== '/central-sign-in',
          handler: 'NetworkFirst',
          options: {
            cacheName: 'html-cache',
          }
        }],
      }),
    ] : []),
  ],
};
