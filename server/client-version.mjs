/** Compara só major.minor.patch. O prefixo `v` não entra na conta. */

export function parseSemver(value) {
  const text = String(value ?? '').trim().replace(/^v/i, '');
  const match = /^(\d+)\.(\d+)\.(\d+)(?:$|[^0-9])/.exec(text);
  if (!match) return null;
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

/**
 * Desktop abaixo do piso precisa atualizar. O app antigo não envia a versão:
 * sem um semver, também fica abaixo. O site não entra nessa conta.
 */
export function clientNeedsUpdate(clientVersion, minimum, isDesktop) {
  if (isDesktop !== true) return false;
  const min = parseSemver(minimum);
  if (!min) return false;
  const client = parseSemver(clientVersion);
  if (!client) return true;
  for (let index = 0; index < 3; index += 1) {
    if (client[index] < min[index]) return true;
    if (client[index] > min[index]) return false;
  }
  return false;
}
