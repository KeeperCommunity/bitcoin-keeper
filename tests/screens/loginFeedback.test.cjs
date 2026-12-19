const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const ts = require('typescript');
const { login } = require('../../src/context/Localization/language/en.json');

// Render only the production feedback subtree. No login logic or native modules.
const file = require.resolve('../../src/screens/LoginScreen/Login.tsx');
const source = ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
let feedback, modalVisible;
let declaration = '';
function visit(node) {
  if (ts.isVariableStatement(node) && node.declarationList.declarations[0].name.getText() === 'inlineError')
    declaration = node.getText();
  if (ts.isJsxAttribute(node) && node.name.getText() === 'visible' &&
      node.getText().includes('loginModal')) modalVisible = node.initializer.expression.getText();
  if (ts.isJsxElement(node) && node.openingElement.tagName.getText() === 'Box' &&
      node.getText().includes('styles.errorMessage')) feedback = node;
  ts.forEachChild(node, visit);
}
visit(source);
const code = ts.transpileModule(declaration + '\n({visible: ' + modalVisible + ', box: ' + feedback.getText() + '})', {
  compilerOptions: { jsx: ts.JsxEmit.React, target: ts.ScriptTarget.ES2020 },
}).outputText;

function render(loginModal, loginError, errMessage) {
  return vm.runInNewContext(code, {
    React: { createElement: (type, props, child) => ({ type, props, child }) },
    Box: 'Box', Text: 'Text', colorMode: 'light', styles: { errorMessage: 'visible', emptyErrorMessage: 'empty' },
    loginModal, internalCheck: false, loginError, errMessage,
  });
}

for (const progress of [true, false]) {
  test(`stable inline feedback with progress=${progress}`, () => {
    for (const [loading, active, message, expected] of [
      [false, false, '', ''],
      [progress, false, '', ''],
      [false, true, login.Incorrect, 'Incorrect Passcode, Try Again!'],
      [false, false, login.Incorrect, ''], // later login retains the old message in state
      [false, true, '', ''],
      [false, true, 'Other feedback', 'Other feedback'],
    ]) {
      const { visible, box } = render(loading, active, message);
      assert.equal(visible, loading);
      const text = box.child;
      assert.equal(text?.type, 'Text');
      assert.equal(box.props.collapsable, false);
      assert.equal(text.props.key, undefined);
      assert.equal(text.child, expected);
      assert.equal(text.props.accessible, !!expected);
      assert.equal(text.props.accessibilityLabel, expected || undefined);
      assert.equal(text.props.style, expected ? 'visible' : 'empty');
    }
  });
}
