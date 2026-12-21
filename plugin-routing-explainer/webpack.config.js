/**
 * flex-plugin passes its own webpack config through this file (its extension hook).
 *
 * flex-plugin 7 bundles webpack 4, whose parser predates `?.` and `??`, and Paste 21 ships both.
 * Compile Paste down first. (Without this the build dies with "heap out of memory": flex-plugin's
 * error printer recurses forever on webpack's real message, "Module parse failed".)
 */
module.exports = (config) => {
  config.module.rules.push({
    test: /\.m?js$/,
    include: /node_modules[\\/]@twilio-paste[\\/]/,
    loader: require.resolve('babel-loader'),
    options: {
      babelrc: false,
      configFile: false,
      compact: true,
      presets: [
        [require.resolve('@babel/preset-env'), { targets: { chrome: '79' }, modules: false }],
      ],
    },
  });
  return config;
};
