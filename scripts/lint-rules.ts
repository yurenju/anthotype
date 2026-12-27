// Lint rules of this project. Loaded by .oxlintrc.json.

interface Node {
  type: string;
  [field: string]: unknown;
}
interface Context {
  report(problem: { node: Node; message: string }): void;
}

/** The function that a statement calls and whose value it then drops. */
function droppedCall(node: Node): string | null {
  let value = node.expression as Node;
  while (['AwaitExpression', 'UnaryExpression', 'ChainExpression'].includes(value.type)) {
    value = (value.argument ?? value.expression) as Node;
  }
  if (value.type !== 'CallExpression') return null;
  const callee = value.callee as Node;
  const name = callee.type === 'MemberExpression' ? (callee.property as Node) : callee;
  return typeof name.name === 'string' ? name.name : null;
}

export default {
  meta: { name: 'anthotype' },
  rules: {
    /** Functions named `try…` return a Result, which holds the only trace of a failure. */
    'no-unused-result': {
      create: (context: Context) => ({
        ExpressionStatement(node: Node) {
          const name = droppedCall(node);
          if (name && /^#?try[A-Z]/.test(name)) {
            context.report({ node, message: `The Result of ${name} is not used.` });
          }
        },
      }),
    },
  },
};
