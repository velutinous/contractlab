import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { api, diff, has, rules, breaking } from '../helpers/util.js';

const obj = (properties, required = []) => ({ type: 'object', required, properties });

describe('compatible additive changes', () => {
  test('new optional response field, new optional parameter and new operation are not breaking', async () => {
    const a = api({ schema: obj({ id: { type: 'string' } }, ['id']) });
    const b = api({ schema: obj({ id: { type: 'string' }, note: { type: 'string' } }, ['id']), params: [{ name: 'q', in: 'query', schema: { type: 'string' } }] });
    b.paths['/other'] = { get: { responses: { 200: { description: 'ok' } } } };
    const fs = await diff(a, b);
    assert.deepEqual(breaking(fs), []);
    assert.ok(has(fs, 'CL046', 'info'));
    assert.ok(has(fs, 'CL014', 'info'));
    assert.ok(has(fs, 'CL002', 'info'));
  });

  test('identical contracts produce no findings', async () => {
    const a = api({ schema: obj({ id: { type: 'string' } }, ['id']) });
    assert.deepEqual(await diff(a, a), []);
  });

  test('renaming a path template parameter is not remove + add', async () => {
    const a = api();
    const b = structuredClone(a);
    b.paths['/things/{thingId}'] = b.paths['/things/{id}'];
    delete b.paths['/things/{id}'];
    b.paths['/things/{thingId}'].parameters[0].name = 'thingId';
    const fs = await diff(a, b);
    assert.deepEqual(rules(fs), ['CL004:info']);
  });
});

describe('removed fields and operations', () => {
  test('removed required response property is breaking, optional one is a warning', async () => {
    const a = api({ schema: obj({ id: { type: 'string' }, name: { type: 'string' }, nick: { type: 'string' } }, ['id', 'name']) });
    const b = api({ schema: obj({ id: { type: 'string' } }, ['id']) });
    const fs = await diff(a, b);
    assert.ok(has(fs, 'CL043', 'breaking'));
    assert.ok(has(fs, 'CL045', 'warning'));
    const f = fs.find((x) => x.rule === 'CL043');
    assert.deepEqual(f.target.field, ['name']);
    assert.equal(f.old.line > 0, true, 'links to the old schema line');
  });

  test('response property no longer required is breaking', async () => {
    const a = api({ schema: obj({ id: { type: 'string' } }, ['id']) });
    const b = api({ schema: obj({ id: { type: 'string' } }, []) });
    assert.ok(has(await diff(a, b), 'CL044', 'breaking'));
  });

  test('removed operation is breaking', async () => {
    const a = api();
    const b = api();
    b.paths = {};
    const fs = await diff(a, b);
    assert.deepEqual(rules(fs), ['CL001:breaking']);
  });

  test('removed request property: warning, or breaking with additionalProperties false', async () => {
    const body = (props, extra = {}) => ({ required: true, content: { 'application/json': { schema: { type: 'object', properties: props, ...extra } } } });
    const a = api({ method: 'post', requestBody: body({ a: { type: 'string' }, b: { type: 'string' } }) });
    const b1 = api({ method: 'post', requestBody: body({ a: { type: 'string' } }) });
    const b2 = api({ method: 'post', requestBody: body({ a: { type: 'string' } }, { additionalProperties: false }) });
    assert.ok(has(await diff(a, b1), 'CL034', 'warning'));
    const fs2 = await diff(a, b2);
    assert.ok(has(fs2, 'CL035', 'breaking'));
  });
});

describe('types', () => {
  test('response type change is breaking; integer → number is breaking for responses', async () => {
    assert.ok(has(await diff(api({ schema: { type: 'string' } }), api({ schema: { type: 'integer' } })), 'CL040', 'breaking'));
    assert.ok(has(await diff(api({ schema: { type: 'integer' } }), api({ schema: { type: 'number' } })), 'CL040', 'breaking'));
    const narrowed = await diff(api({ schema: { type: 'number' } }), api({ schema: { type: 'integer' } }));
    assert.deepEqual(breaking(narrowed), []);
  });

  test('request direction is reversed: integer → number is compatible, number → integer is breaking', async () => {
    const p = (t) => [{ name: 'n', in: 'query', schema: { type: t } }];
    assert.deepEqual(breaking(await diff(api({ params: p('integer') }), api({ params: p('number') }))), []);
    assert.ok(has(await diff(api({ params: p('number') }), api({ params: p('integer') })), 'CL030', 'breaking'));
  });
});

describe('enums', () => {
  test('response enum value added is a warning; removed is info', async () => {
    const fs = await diff(api({ schema: { type: 'string', enum: ['a', 'b'] } }), api({ schema: { type: 'string', enum: ['a', 'c'] } }));
    assert.ok(has(fs, 'CL042', 'warning'));
    assert.ok(has(fs, 'CL049', 'info'));
  });

  test('request enum value removed is breaking; added is info', async () => {
    const p = (e) => [{ name: 's', in: 'query', schema: { type: 'string', enum: e } }];
    const fs = await diff(api({ params: p(['a', 'b']) }), api({ params: p(['a', 'c']) }));
    assert.ok(has(fs, 'CL032', 'breaking'));
    assert.ok(has(fs, 'CL039', 'info'));
  });

  test('a shared enum schema is judged per direction', async () => {
    const mk = (values) => ({
      ...api({ params: [{ name: 's', in: 'query', schema: { $ref: '#/components/schemas/S' } }], schema: obj({ s: { $ref: '#/components/schemas/S' } }, ['s']) }),
      components: { schemas: { S: { type: 'string', enum: values } } },
    });
    const fs = await diff(mk(['a', 'b']), mk(['a', 'b', 'c']));
    assert.ok(fs.some((f) => f.rule === 'CL039' && f.direction === 'request'));
    assert.ok(fs.some((f) => f.rule === 'CL042' && f.direction === 'response'));
  });

  test('free-form request field restricted to an enum is breaking', async () => {
    const p = (s) => [{ name: 's', in: 'query', schema: s }];
    assert.ok(has(await diff(api({ params: p({ type: 'string' }) }), api({ params: p({ type: 'string', enum: ['x'] }) })), 'CL038', 'breaking'));
  });
});

describe('nullability', () => {
  test('3.0 nullable: true added to a response field is breaking', async () => {
    const fs = await diff(api({ version: '3.0.3', schema: obj({ e: { type: 'string' } }, ['e']) }), api({ version: '3.0.3', schema: obj({ e: { type: 'string', nullable: true } }, ['e']) }));
    assert.deepEqual(rules(fs), ['CL041:breaking']);
  });

  test('3.1 type: [string, "null"] added to a response field is breaking', async () => {
    const fs = await diff(api({ schema: obj({ e: { type: 'string' } }, ['e']) }), api({ schema: obj({ e: { type: ['string', 'null'] } }, ['e']) }));
    assert.deepEqual(rules(fs), ['CL041:breaking']);
  });

  test('3.0 nullable and 3.1 null type are equivalent across versions', async () => {
    const fs = await diff(api({ version: '3.0.3', schema: { type: 'string', nullable: true } }), api({ version: '3.1.0', schema: { type: ['string', 'null'] } }));
    assert.deepEqual(fs, []);
  });

  test('3.0 nullable without type has no effect (per OpenAPI 3.0.4) and is flagged', async () => {
    const fs = await diff(api({ version: '3.0.3', schema: obj({ e: {} }, ['e']) }), api({ version: '3.0.3', schema: obj({ e: { nullable: true } }, ['e']) }));
    assert.ok(!has(fs, 'CL041'));
    assert.ok(has(fs, 'CL085', 'review'));
  });

  test('request field no longer accepting null is breaking', async () => {
    const body = (s) => ({ content: { 'application/json': { schema: obj({ n: s }) } } });
    assert.ok(has(await diff(api({ method: 'post', requestBody: body({ type: ['string', 'null'] }) }), api({ method: 'post', requestBody: body({ type: 'string' }) })), 'CL031', 'breaking'));
  });
});

describe('authentication', () => {
  const schemes = { components: { securitySchemes: { key: { type: 'apiKey', in: 'header', name: 'X-Key' }, oauth: { type: 'oauth2', flows: { clientCredentials: { tokenUrl: 'https://auth.example.test/token', scopes: { read: 'r', write: 'w' } } } } } } };

  test('authentication newly required is breaking', async () => {
    const a = api({ extra: schemes });
    const b = api({ extra: { ...schemes, security: [{ key: [] }] } });
    assert.ok(has(await diff(a, b), 'CL070', 'breaking'));
  });

  test('extra OAuth scope is breaking; alternative scheme added is info', async () => {
    const a = api({ extra: schemes, security: [{ oauth: ['read'] }] });
    const b = api({ extra: schemes, security: [{ oauth: ['read', 'write'] }] });
    assert.ok(has(await diff(a, b), 'CL072', 'breaking'));
    const c = api({ extra: schemes, security: [{ oauth: ['read'] }, { key: [] }] });
    assert.deepEqual(rules(await diff(a, c)), ['CL074:info']);
  });

  test('accepted credentials replaced is breaking', async () => {
    const a = api({ extra: schemes, security: [{ key: [] }] });
    const b = api({ extra: schemes, security: [{ oauth: ['read'] }] });
    assert.ok(has(await diff(a, b), 'CL071', 'breaking'));
  });

  test('API key moved from header to query is breaking', async () => {
    const a = api({ extra: schemes, security: [{ key: [] }] });
    const b = structuredClone(a);
    b.components.securitySchemes.key = { type: 'apiKey', in: 'query', name: 'key' };
    assert.ok(has(await diff(a, b), 'CL073', 'breaking'));
  });

  test('authentication removed is info', async () => {
    const a = api({ extra: schemes, security: [{ key: [] }] });
    const b = api({ extra: schemes, security: [] });
    assert.deepEqual(rules(await diff(a, b)), ['CL074:info']);
  });
});

describe('parameters, bodies, statuses and content types', () => {
  test('new required parameter and optional → required are breaking; removed parameter warns', async () => {
    const a = api({ params: [{ name: 'a', in: 'query', schema: { type: 'string' } }, { name: 'gone', in: 'header', schema: { type: 'string' } }] });
    const b = api({ params: [{ name: 'a', in: 'query', required: true, schema: { type: 'string' } }, { name: 'b', in: 'query', required: true, schema: { type: 'string' } }] });
    const fs = await diff(a, b);
    assert.ok(has(fs, 'CL011', 'breaking'));
    assert.ok(has(fs, 'CL010', 'breaking'));
    assert.ok(has(fs, 'CL013', 'warning'));
  });

  test('header parameter names are case-insensitive', async () => {
    const a = api({ params: [{ name: 'X-Trace', in: 'header', schema: { type: 'string' } }] });
    const b = api({ params: [{ name: 'x-trace', in: 'header', schema: { type: 'string' } }] });
    assert.deepEqual(await diff(a, b), []);
  });

  test('serialization change needs review', async () => {
    const a = api({ params: [{ name: 'ids', in: 'query', schema: { type: 'array', items: { type: 'string' } } }] });
    const b = api({ params: [{ name: 'ids', in: 'query', style: 'pipeDelimited', schema: { type: 'array', items: { type: 'string' } } }] });
    assert.ok(has(await diff(a, b), 'CL015', 'review'));
  });

  test('request body made required and media type dropped are breaking', async () => {
    const a = api({ method: 'post', requestBody: { content: { 'application/json': { schema: { type: 'object' } }, 'application/xml': { schema: { type: 'object' } } } } });
    const b = api({ method: 'post', requestBody: { required: true, content: { 'application/json; charset=utf-8': { schema: { type: 'object' } } } } });
    const fs = await diff(a, b);
    assert.ok(has(fs, 'CL020', 'breaking'));
    assert.ok(has(fs, 'CL021', 'breaking'));
    assert.ok(!fs.some((f) => f.message.includes('application/json is no longer')), 'charset parameter is ignored');
  });

  test('status codes: 200 removed breaking, 404 removed warning, new 202 warning, covered by 2XX downgraded', async () => {
    const r = (codes) => Object.fromEntries(codes.map((c) => [c, { description: c }]));
    let fs = await diff(api({ responses: r(['200', '404']) }), api({ responses: r(['201', '202']) }));
    assert.ok(has(fs, 'CL060', 'breaking'));
    assert.ok(has(fs, 'CL061', 'warning'));
    assert.ok(has(fs, 'CL062', 'warning'));
    fs = await diff(api({ responses: r(['200']) }), api({ responses: r(['2XX']) }));
    assert.ok(has(fs, 'CL060', 'warning'));
  });

  test('response media type removed is breaking', async () => {
    const a = api({ responses: { 200: { description: 'ok', content: { 'application/json': { schema: { type: 'object' } }, 'text/csv': {} } } } });
    const b = api({ responses: { 200: { description: 'ok', content: { 'application/json': { schema: { type: 'object' } } } } } });
    assert.ok(has(await diff(a, b), 'CL064', 'breaking'));
  });

  test('required response header removed is breaking', async () => {
    const mk = (h) => api({ responses: { 200: { description: 'ok', headers: h } } });
    assert.ok(has(await diff(mk({ 'X-Rate': { required: true, schema: { type: 'integer' } } }), mk({})), 'CL066', 'breaking'));
  });

  test('server base path change warns', async () => {
    const a = api({ extra: { servers: [{ url: 'https://api.example.test/v1' }] } });
    const b = api({ extra: { servers: [{ url: 'https://api.example.test/v2' }] } });
    assert.ok(has(await diff(a, b), 'CL086', 'warning'));
  });
});

describe('constraints', () => {
  test('tightened request bounds are breaking; loosened response bounds warn', async () => {
    const p = (s) => [{ name: 'q', in: 'query', schema: s }];
    assert.ok(has(await diff(api({ params: p({ type: 'string', maxLength: 50 }) }), api({ params: p({ type: 'string', maxLength: 20 }) })), 'CL036', 'breaking'));
    assert.ok(has(await diff(api({ params: p({ type: 'integer', minimum: 0 }) }), api({ params: p({ type: 'integer', exclusiveMinimum: 0 }) })), 'CL036', 'breaking'));
    assert.ok(has(await diff(api({ schema: { type: 'string', maxLength: 20 } }), api({ schema: { type: 'string', maxLength: 50 } })), 'CL047', 'warning'));
  });

  test('3.0 boolean exclusiveMinimum equals 3.1 numeric exclusiveMinimum', async () => {
    const fs = await diff(api({ version: '3.0.3', schema: { type: 'number', minimum: 0, exclusiveMinimum: true } }), api({ version: '3.1.0', schema: { type: 'number', exclusiveMinimum: 0 } }));
    assert.deepEqual(fs, []);
  });

  test('changed pattern needs review', async () => {
    const fs = await diff(api({ schema: { type: 'string', pattern: '^[a-z]+$' } }), api({ schema: { type: 'string', pattern: '^[a-z0-9]+$' } }));
    assert.deepEqual(rules(fs), ['CL081:review']);
  });
});

describe('ambiguous cases that need a human', () => {
  test('oneOf variant added', async () => {
    const fs = await diff(api({ schema: { oneOf: [{ type: 'string' }, { type: 'integer' }] } }), api({ schema: { oneOf: [{ type: 'string' }, { type: 'integer' }, { type: 'boolean' }] } }));
    assert.ok(has(fs, 'CL080', 'review'));
  });

  test('plain schema replaced by anyOf', async () => {
    assert.ok(has(await diff(api({ schema: { type: 'string' } }), api({ schema: { anyOf: [{ type: 'string' }, { type: 'null' }] } })), 'CL080', 'review'));
  });

  test('unsupported keyword that changed', async () => {
    const fs = await diff(api({ schema: { type: 'object', patternProperties: { '^x': { type: 'string' } } } }), api({ schema: { type: 'object', patternProperties: { '^x': { type: 'integer' } } } }));
    assert.ok(has(fs, 'CL083', 'review'));
  });

  test('discriminator mapping changed', async () => {
    const a = api({ schema: { type: 'object', discriminator: { propertyName: 'kind' } } });
    const b = api({ schema: { type: 'object', discriminator: { propertyName: 'type' } } });
    assert.ok(has(await diff(a, b), 'CL082', 'review'));
  });

  test('unresolvable reference', async () => {
    const fs = await diff(api({ schema: { type: 'string' } }), api({ schema: { $ref: '#/components/schemas/Missing' } }));
    assert.ok(has(fs, 'CL084', 'review'));
  });
});

describe('schema features', () => {
  test('allOf is merged before comparing', async () => {
    const a = { ...api({ schema: { allOf: [{ $ref: '#/components/schemas/Base' }, obj({ extra: { type: 'string' } }, ['extra'])] } }), components: { schemas: { Base: obj({ id: { type: 'string' } }, ['id']) } } };
    const b = { ...api({ schema: obj({ id: { type: 'string' }, extra: { type: 'string' } }, ['id', 'extra']) }) };
    assert.deepEqual(breaking(await diff(a, b)), []);
  });

  test('readOnly ignored in requests and writeOnly ignored in responses', async () => {
    const body = (s) => ({ content: { 'application/json': { schema: s } } });
    const a = api({ method: 'post', requestBody: body(obj({ id: { type: 'string', readOnly: true }, pw: { type: 'string', writeOnly: true } })), schema: obj({ id: { type: 'string', readOnly: true }, pw: { type: 'string', writeOnly: true } }) });
    const b = api({ method: 'post', requestBody: body(obj({ id: { type: 'integer', readOnly: true }, pw: { type: 'string', writeOnly: true } })), schema: obj({ id: { type: 'string', readOnly: true }, pw: { type: 'integer', writeOnly: true } }) });
    assert.deepEqual(breaking(await diff(a, b)), []);
  });

  test('recursive schemas terminate', async () => {
    const tree = (t) => ({ ...api({ schema: { $ref: '#/components/schemas/Node' } }), components: { schemas: { Node: obj({ v: { type: t }, children: { type: 'array', items: { $ref: '#/components/schemas/Node' } } }, ['v']) } } });
    const fs = await diff(tree('string'), tree('integer'));
    assert.ok(has(fs, 'CL040', 'breaking'));
  });

  test('additionalProperties false: new response property becomes a warning', async () => {
    const fs = await diff(api({ schema: { ...obj({ a: { type: 'string' } }), additionalProperties: false } }), api({ schema: { ...obj({ a: { type: 'string' }, b: { type: 'string' } }), additionalProperties: false } }));
    assert.ok(has(fs, 'CL046', 'warning'));
  });

  test('severity override and ignore', async () => {
    const a = api({ schema: { type: 'string', enum: ['a'] } });
    const b = api({ schema: { type: 'string', enum: ['a', 'b'] } });
    assert.ok(has(await diff(a, b, { severityOverrides: { CL042: 'breaking' } }), 'CL042', 'breaking'));
    assert.deepEqual((await diff(a, b, { ignore: ['CL042'] })).filter((f) => f.rule === 'CL042'), []);
  });

  test('findings link to exact lines of the right file', async () => {
    const a = `openapi: 3.1.0
info: {title: T, version: '1'}
paths:
  /x:
    get:
      responses:
        '200':
          description: ok
          content:
            application/json:
              schema:
                type: object
                required: [a]
                properties:
                  a:
                    type: string
`;
    const b = a.replace('                    type: string', '                    type: [string, "null"]');
    const [f] = await diff(a, b);
    assert.equal(f.rule, 'CL041');
    assert.equal(f.new.line, 16);
    assert.equal(f.new.pointer, '/paths/~1x/get/responses/200/content/application~1json/schema/properties/a/type');
  });
});
