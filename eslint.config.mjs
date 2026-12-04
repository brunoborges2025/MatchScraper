import firebaseRulesPlugin from '@firebase/eslint-plugin-security-rules';

export default [
  {
    ignores: ['dist/**/*', 'node_modules/**/*', 'radar-imobiliario/**/*'],
  },
  firebaseRulesPlugin.configs['flat/recommended'],
];
