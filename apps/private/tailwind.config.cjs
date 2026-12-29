// Shared UI imports are tracked by sync_shared_ui.py. Only ship utilities used by
// those primitives and the site's own pages, instead of the entire starter kit.
const {files} = require('./.openai/shared-ui.json');

module.exports = {
  content: [
    './app/**/*.{ts,tsx}',
    './components/*.tsx',
    ...Object.keys(files).filter(path => path.startsWith('components/ui/')).map(path => './' + path),
  ],
};
