import { expect, test } from 'claude-code/testing'

import { refuseCommand } from '../hooks/guard'

const BIN = '/home/me/.code-beaver/bin/code-beaver'
const allowed = (command: string) => refuseCommand(command, [BIN, '/opt/my apps/code-beaver']) === null

test('a reviewer runs the review, finding and assess commands', async () => {
  expect(allowed(`${BIN} review brief --dir /repo --request review-request-ab`)).toBe(true)
  expect(allowed(`${BIN} review source --dir '/re po' --request r`)).toBe(true)
  expect(allowed(`${BIN} review publish --dir /repo --request r --fingerprint f <<'CB_REPORT'\n{"a":"$(rm -rf /); |"}\nCB_REPORT`)).toBe(true)
  expect(allowed(`${BIN} finding CB-0001 --dir /repo`)).toBe(true)
  expect(allowed(`${BIN} assess CB-0001 absent --dir /repo --note "guarded now"`)).toBe(true)
  expect(allowed(`'/opt/my apps/code-beaver' findings --dir '/it'\\''s'`)).toBe(true)
  expect(allowed(`grep -rn "def avg" src`)).toBe(true)
})

test('a reviewer runs nothing that writes', async () => {
  for (const command of [
    'rm -rf src',
    `${BIN} resolve CB-0001`,
    `${BIN} call data.purge '{}'`,
    `${BIN} stop`,
    `${BIN} findings; rm -rf src`,
    `${BIN} findings && git push`,
    `${BIN} findings | tee out`,
    `${BIN} findings > out`,
    `${BIN} findings\nrm -rf src`,
    `${BIN} finding $(touch x)`,
    `${BIN} assess CB-0001 absent --note "$(touch x)"`,
    `${BIN} finding "\`touch x\`"`,
    `/tmp/code-beaver findings`,
    `grep x src > out`,
    `${BIN} review publish --request r <<'END'\n{}\nEND\nrm -rf src`,
    `${BIN} review publish --request r <<'END'\n{}\nEND\nrm -rf src\nEND`,
    `${BIN} review publish --request r <<END\n$(touch x)\nEND`,
    `${BIN} findings <<'END'\nx\nEND`,
    `grep x <<'END'\nx\nEND`,
    '',
  ]) {
    expect([command, allowed(command)]).toEqual([command, false])
  }
})
