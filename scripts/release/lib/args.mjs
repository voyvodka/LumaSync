/** `--name value` from the command line; exits with a workflow error when it is missing. */
export function requiredArg(name) {
  const i = process.argv.indexOf(`--${name}`);
  const value = i === -1 ? undefined : process.argv[i + 1];
  if (!value) failWith([`--${name} is required`]);
  return value;
}

export function failWith(problems) {
  for (const problem of problems) console.error(`::error::${problem}`);
  process.exit(1);
}
