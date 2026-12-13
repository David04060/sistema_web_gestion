import { URL } from 'node:url';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';

test('El código local retira los módulos exclusivos y el contexto de autorización restringida', () => {
  assert.doesNotMatch(readFileSync(new URL('../src/shared/documental/contexto.ts',import.meta.url),'utf8'),/ejecutarRestringido|app\.tipo_restringido_id/);
});
