// Python writes .pyc files next to the modules it imports, which for a system interpreter (the Homebrew
// Cellar) is outside every write allowance: each import would be denied and reported. A value the caller
// already exports stays.
export function withoutPythonBytecode(environment: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return { PYTHONDONTWRITEBYTECODE: "1", ...environment };
}
