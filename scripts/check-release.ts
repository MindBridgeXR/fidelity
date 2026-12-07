import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

// Check Git's upload candidates without reading ignored environment/credential files.
try {
  const paths = [
    ...new Set(
      execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '-z'], {
        encoding: 'utf8',
      })
        .split('\0')
        .filter(Boolean),
    ),
  ];
  const problems: string[] = [];
  for (const path of paths) {
    if (
      /^(\.cache|node_modules|dist|dist-seed|backups|certs|apple-wallet|coverage|test-results|playwright-report)\//.test(
        path,
      ) ||
      (/(^|\/)\.env(?:\.|$)/.test(path) &&
        !['.env.example', '.env.production.example'].includes(path)) ||
      /\.(key|p12|pfx|p8|dump|backup|log|tmp|temp|tsbuildinfo)$/.test(path) ||
      /(^|\/)\.DS_Store$/.test(path)
    ) {
      problems.push(`${path}: private or generated file`);
      continue;
    }
    const contents = readFileSync(path, 'utf8');
    if (
      /-----BEGIN (?:ENCRYPTED |RSA |EC |OPENSSH )?PRIVATE KEY-----\r?\n[A-Za-z0-9+/=]{20}/.test(
        contents,
      ) ||
      /(?:ghp_|github_pat_)[A-Za-z0-9_]{30,}/.test(contents) ||
      /AKIA[0-9A-Z]{16}/.test(contents)
    )
      problems.push(`${path}: possible embedded credential`);
  }
  for (const path of [
    '.env',
    '.cache/release-test',
    'apple-wallet/signerKey.pem',
    'backups/release-test',
    'certs/private.key',
  ]) {
    try {
      execFileSync('git', ['check-ignore', '-q', path]);
    } catch {
      problems.push(`${path}: missing Git exclusion`);
    }
  }
  if (problems.length) {
    console.error(problems.join('\n')); // Paths/categories only, never matched values.
    process.exitCode = 1;
  } else
    console.log(
      `Release file checks passed (${paths.length} Git candidates; private files excluded).`,
    );
} catch {
  console.error(
    'Release file check failed. Initialize Git and check file access; no file contents were logged.',
  );
  process.exitCode = 1;
}
