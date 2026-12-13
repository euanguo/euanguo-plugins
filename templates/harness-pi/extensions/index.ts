export default function registerExtension(pi: { on: (event: string, handler: (...args: unknown[]) => unknown) => void }) {
  // Hook Pi lifecycle events here.
  void pi;
}
