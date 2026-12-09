// The compatibility rule catalog. docs/RULES.md is generated from this file
// (npm run docs:rules) and a test fails if the two drift apart.
//
// Severity meanings:
//   breaking - existing, correctly written consumers can fail.
//   review   - ContractLab cannot decide; a human must look (ambiguous schemas,
//              unsupported keywords, unresolved references).
//   warning  - some consumers can fail depending on how they were written.
//   info     - compatible change, recorded for the changelog.

export const SEVERITIES = /** @type {const} */ (['breaking', 'review', 'warning', 'info']);
export const SEVERITY_RANK = { breaking: 4, review: 3, warning: 2, info: 1 };

/**
 * @typedef {'breaking'|'review'|'warning'|'info'} Severity
 * @typedef {{ id: string, name: string, severity: Severity, group: string, direction: 'request'|'response'|'both'|'n/a', title: string, why: string, migrations: string[], assumptions?: string[] }} Rule
 */

/** @type {Rule[]} */
export const RULES = [
  // ---- Operations
  { id: 'CL001', name: 'operation-removed', severity: 'breaking', group: 'Operations', direction: 'n/a', title: 'Operation removed',
    why: 'Consumers calling this method and path will get 404/405 from the new version.',
    migrations: ['Keep the operation and mark it `deprecated: true` until consumers have moved.', 'Serve the old operation as a thin adapter over the new one.', 'Publish the removal in a new major API version.'] },
  { id: 'CL002', name: 'operation-added', severity: 'info', group: 'Operations', direction: 'n/a', title: 'Operation added',
    why: 'New operations do not affect existing consumers.', migrations: [] },
  { id: 'CL003', name: 'operation-deprecated', severity: 'info', group: 'Operations', direction: 'n/a', title: 'Operation deprecated',
    why: 'Deprecation is a signal, not a behaviour change.', migrations: ['Tell affected consumers the removal date.'] },
  { id: 'CL004', name: 'path-parameter-renamed', severity: 'info', group: 'Operations', direction: 'n/a', title: 'Path template parameter renamed',
    why: 'Only the name inside {braces} changed; the URL a consumer sends is the same.', migrations: [] },

  // ---- Parameters
  { id: 'CL010', name: 'required-parameter-added', severity: 'breaking', group: 'Parameters', direction: 'request', title: 'New required parameter',
    why: 'Existing consumers do not send it, so the new version can reject their requests.',
    migrations: ['Make the parameter optional with a server-side default.', 'Accept requests without it for a transition period and log who omits it.'] },
  { id: 'CL011', name: 'parameter-became-required', severity: 'breaking', group: 'Parameters', direction: 'request', title: 'Parameter became required',
    why: 'Consumers that omitted the optional parameter will be rejected.',
    migrations: ['Keep it optional and apply a default.', 'Find consumers that omit it (see affected consumers) before tightening.'] },
  { id: 'CL012', name: 'parameter-became-optional', severity: 'info', group: 'Parameters', direction: 'request', title: 'Parameter became optional',
    why: 'Consumers that send it keep working.', migrations: [] },
  { id: 'CL013', name: 'parameter-removed', severity: 'warning', group: 'Parameters', direction: 'request', title: 'Parameter removed',
    why: 'Consumers may still send it. Most servers ignore unknown query and header parameters, so the request succeeds but the value no longer has an effect.',
    migrations: ['Keep accepting the parameter and translate it to the new behaviour.', 'Reject it explicitly with a clear 400 so consumers notice.'],
    assumptions: ['Assumes the server ignores unknown parameters rather than rejecting them.'] },
  { id: 'CL014', name: 'optional-parameter-added', severity: 'info', group: 'Parameters', direction: 'request', title: 'Optional parameter added',
    why: 'Existing consumers do not send it and are unaffected.', migrations: [] },
  { id: 'CL015', name: 'parameter-serialization-changed', severity: 'review', group: 'Parameters', direction: 'request', title: 'Parameter serialization changed',
    why: '`style`, `explode` or `content` changed, so the same value may be encoded differently on the wire.',
    migrations: ['Accept both encodings during a transition period.'] },

  // ---- Request bodies
  { id: 'CL020', name: 'request-body-became-required', severity: 'breaking', group: 'Request body', direction: 'request', title: 'Request body became required',
    why: 'Consumers that send no body will be rejected.', migrations: ['Keep the body optional and apply defaults.'] },
  { id: 'CL021', name: 'request-media-type-removed', severity: 'breaking', group: 'Request body', direction: 'request', title: 'Request media type no longer accepted',
    why: 'Consumers sending this Content-Type will receive 415.', migrations: ['Keep accepting the old media type and convert it server-side.'] },
  { id: 'CL022', name: 'request-media-type-added', severity: 'info', group: 'Request body', direction: 'request', title: 'Request media type added',
    why: 'Additional accepted input does not affect existing consumers.', migrations: [] },
  { id: 'CL023', name: 'request-body-removed', severity: 'warning', group: 'Request body', direction: 'request', title: 'Request body removed',
    why: 'Consumers may still send a body that is now ignored or rejected.', migrations: ['Ignore the body explicitly and document it.'],
    assumptions: ['Assumes the server ignores an unexpected body.'] },

  // ---- Request schemas (consumer writes, provider reads: the new schema must accept everything the old one did)
  { id: 'CL030', name: 'request-type-narrowed', severity: 'breaking', group: 'Request schema', direction: 'request', title: 'Request field accepts fewer types',
    why: 'Values that were valid before are now rejected.', migrations: ['Accept both types and normalise server-side.', 'Add a new field with the new type and deprecate the old one.'] },
  { id: 'CL031', name: 'request-null-rejected', severity: 'breaking', group: 'Request schema', direction: 'request', title: 'Request field no longer accepts null',
    why: 'Consumers that send null will be rejected.', migrations: ['Keep accepting null and treat it as "not set".'] },
  { id: 'CL032', name: 'request-enum-value-removed', severity: 'breaking', group: 'Request schema', direction: 'request', title: 'Request enum value removed',
    why: 'Consumers sending the removed value will be rejected.', migrations: ['Keep accepting the old value and map it to its replacement.'] },
  { id: 'CL033', name: 'request-property-required', severity: 'breaking', group: 'Request schema', direction: 'request', title: 'Request property now required',
    why: 'Consumers that omit it will be rejected.', migrations: ['Keep it optional and default it server-side.'] },
  { id: 'CL034', name: 'request-property-removed', severity: 'warning', group: 'Request schema', direction: 'request', title: 'Request property removed',
    why: 'Consumers may still send it; the value is silently ignored, which can lose data.',
    migrations: ['Keep accepting the property and map it to its replacement.'],
    assumptions: ['Assumes unknown properties are ignored (additionalProperties is not false).'] },
  { id: 'CL035', name: 'request-additional-properties-rejected', severity: 'breaking', group: 'Request schema', direction: 'request', title: 'Request rejects properties it used to accept',
    why: '`additionalProperties: false` now rejects properties consumers send.', migrations: ['Leave additionalProperties open, or list every property consumers send.'] },
  { id: 'CL036', name: 'request-constraint-tightened', severity: 'breaking', group: 'Request schema', direction: 'request', title: 'Request validation tightened',
    why: 'A bound, length, item count, multipleOf or pattern now rejects values that were valid.', migrations: ['Keep the old bound for existing consumers and enforce the new one only for new clients.'] },
  { id: 'CL037', name: 'request-default-changed', severity: 'warning', group: 'Request schema', direction: 'request', title: 'Request default changed',
    why: 'Consumers that relied on the old default now get different behaviour without changing their request.', migrations: ['Keep the old default; ask consumers to opt in to the new one explicitly.'] },
  { id: 'CL038', name: 'request-enum-introduced', severity: 'breaking', group: 'Request schema', direction: 'request', title: 'Request field restricted to an enum',
    why: 'A free-form field now only accepts listed values.', migrations: ['Accept unknown values and map them, or log them before enforcing the enum.'] },
  { id: 'CL039', name: 'request-accepts-more', severity: 'info', group: 'Request schema', direction: 'request', title: 'Request accepts more input',
    why: 'Widening what the provider accepts is compatible.', migrations: [] },

  // ---- Response schemas (provider writes, consumer reads: the new output must stay within what the old schema promised)
  { id: 'CL040', name: 'response-type-changed', severity: 'breaking', group: 'Response schema', direction: 'response', title: 'Response field type changed',
    why: 'Consumers parse the old type; a new type can make them fail.', migrations: ['Keep the old field and type; add a new field for the new representation.', 'Serve the new type behind a new media type or API version.'] },
  { id: 'CL041', name: 'response-became-nullable', severity: 'breaking', group: 'Response schema', direction: 'response', title: 'Response field can now be null',
    why: 'Consumers written against the old contract dereference the value without a null check.',
    migrations: ['Keep the field non-null (use a sentinel or omit the object) and add a new nullable field.', 'Ship the null-handling change to every consumer first (expand/contract), then make it nullable.'] },
  { id: 'CL042', name: 'response-enum-value-added', severity: 'warning', group: 'Response schema', direction: 'response', title: 'Response may contain a new enum value',
    why: 'Consumers that switch over the value exhaustively or validate it strictly can fail on the new value.',
    migrations: ['Only send the new value to consumers that opted in.', 'Document a fallback for unknown values and confirm consumers implement it.'],
    assumptions: ['Escalated to breaking for a consumer that asserts the field is one of a fixed list of values.'] },
  { id: 'CL043', name: 'response-required-property-removed', severity: 'breaking', group: 'Response schema', direction: 'response', title: 'Required response property removed',
    why: 'Consumers read a property the old contract guaranteed.', migrations: ['Keep returning the property (deprecate it first).'] },
  { id: 'CL044', name: 'response-property-became-optional', severity: 'breaking', group: 'Response schema', direction: 'response', title: 'Response property no longer guaranteed',
    why: 'The property was required and may now be missing.', migrations: ['Keep it required; return an empty value instead of omitting it.'] },
  { id: 'CL045', name: 'response-optional-property-removed', severity: 'warning', group: 'Response schema', direction: 'response', title: 'Optional response property removed',
    why: 'It was optional, but consumers that use it lose data silently.', migrations: ['Deprecate the property before removing it.'] },
  { id: 'CL046', name: 'response-property-added', severity: 'info', group: 'Response schema', direction: 'response', title: 'Response property added',
    why: 'Additive change. It becomes a warning when the old schema said `additionalProperties: false`, because strict consumers may reject unknown properties.', migrations: [] },
  { id: 'CL047', name: 'response-constraint-loosened', severity: 'warning', group: 'Response schema', direction: 'response', title: 'Response values may fall outside old bounds',
    why: 'A bound, length or pattern the consumer relied on was relaxed or removed.', migrations: ['Keep the old bounds on this field; add a new field for wider values.'] },
  { id: 'CL048', name: 'format-changed', severity: 'warning', group: 'Response schema', direction: 'both', title: 'Format changed',
    why: '`format` changed; parsers keyed on it (dates, UUIDs, int64) may behave differently.', migrations: ['Keep the old format and add a new field.'] },
  { id: 'CL049', name: 'response-narrowed', severity: 'info', group: 'Response schema', direction: 'response', title: 'Response is more specific',
    why: 'The provider promises less variety than before; compatible for consumers.', migrations: [] },
  { id: 'CL050', name: 'response-additional-properties-allowed', severity: 'warning', group: 'Response schema', direction: 'response', title: 'Response may contain undeclared properties',
    why: 'The old contract said `additionalProperties: false`; strict consumers may reject extra properties.', migrations: ['Add new properties only behind a new version for strict consumers.'] },

  // ---- Responses
  { id: 'CL060', name: 'success-status-removed', severity: 'breaking', group: 'Responses', direction: 'response', title: 'Success status code removed',
    why: 'Consumers checking for this exact status treat the new one as a failure.', migrations: ['Keep returning the old status code.'] },
  { id: 'CL061', name: 'error-status-removed', severity: 'warning', group: 'Responses', direction: 'response', title: 'Documented error status removed',
    why: 'Consumers handling this error specifically will fall into their generic error path.', migrations: ['Document what is returned instead.'] },
  { id: 'CL062', name: 'success-status-added', severity: 'warning', group: 'Responses', direction: 'response', title: 'New success status code',
    why: 'Consumers that check for one exact success code may treat the new one as an error.', migrations: ['Return the new status only to consumers that ask for it (Prefer header or a new operation).'] },
  { id: 'CL063', name: 'error-status-added', severity: 'info', group: 'Responses', direction: 'response', title: 'New error status code documented',
    why: 'Consumers already need a generic error path; documenting a new error is compatible.', migrations: [] },
  { id: 'CL064', name: 'response-media-type-removed', severity: 'breaking', group: 'Responses', direction: 'response', title: 'Response media type removed',
    why: 'Consumers that request or parse this media type will fail.', migrations: ['Keep producing the old media type.'] },
  { id: 'CL065', name: 'response-media-type-added', severity: 'info', group: 'Responses', direction: 'response', title: 'Response media type added',
    why: 'Consumers keep receiving the media types they ask for.', migrations: [],
    assumptions: ['Assumes the provider honours the Accept header.'] },
  { id: 'CL066', name: 'required-response-header-removed', severity: 'breaking', group: 'Responses', direction: 'response', title: 'Required response header removed or optional',
    why: 'Consumers read a header the old contract guaranteed.', migrations: ['Keep sending the header.'] },
  { id: 'CL067', name: 'optional-response-header-removed', severity: 'warning', group: 'Responses', direction: 'response', title: 'Optional response header removed',
    why: 'Consumers that use the header lose it silently.', migrations: ['Deprecate the header first.'] },

  // ---- Authentication
  { id: 'CL070', name: 'authentication-required', severity: 'breaking', group: 'Authentication', direction: 'request', title: 'Authentication now required',
    why: 'Anonymous consumers will receive 401.', migrations: ['Keep anonymous access for existing consumers and require auth for new clients.', 'Issue credentials to every consumer before switching.'] },
  { id: 'CL071', name: 'authentication-alternative-removed', severity: 'breaking', group: 'Authentication', direction: 'request', title: 'Accepted credentials changed',
    why: 'A way of authenticating that consumers used is no longer accepted.', migrations: ['Accept both schemes during the migration.'] },
  { id: 'CL072', name: 'authentication-scopes-added', severity: 'breaking', group: 'Authentication', direction: 'request', title: 'Additional OAuth scopes required',
    why: 'Existing tokens lack the new scopes and will receive 403.', migrations: ['Grant the new scopes to existing clients before enforcing them.'] },
  { id: 'CL073', name: 'security-scheme-changed', severity: 'breaking', group: 'Authentication', direction: 'request', title: 'Security scheme definition changed',
    why: 'The scheme type, HTTP scheme, or API-key name/location changed, so consumers send credentials the wrong way.', migrations: ['Add a new scheme and accept both.'] },
  { id: 'CL074', name: 'authentication-relaxed', severity: 'info', group: 'Authentication', direction: 'request', title: 'Authentication relaxed',
    why: 'More ways to authenticate (or none) is compatible.', migrations: [] },

  // ---- Needs human review
  { id: 'CL080', name: 'composition-changed', severity: 'review', group: 'Needs review', direction: 'both', title: 'oneOf / anyOf / not changed',
    why: 'Whether a change to a composed schema is compatible depends on how variants overlap, which ContractLab does not decide.', migrations: ['Check each variant by hand; add consumer examples covering each variant.'] },
  { id: 'CL081', name: 'pattern-changed', severity: 'review', group: 'Needs review', direction: 'both', title: 'Regular expression changed',
    why: 'Deciding whether one regex accepts a subset of another is not done automatically.', migrations: ['Add consumer examples with real values to test the new pattern.'] },
  { id: 'CL082', name: 'discriminator-changed', severity: 'review', group: 'Needs review', direction: 'both', title: 'Discriminator changed',
    why: 'Polymorphic deserialisation in consumers depends on the discriminator property and mapping.', migrations: ['Keep existing mapping values.'] },
  { id: 'CL083', name: 'unsupported-keyword', severity: 'review', group: 'Needs review', direction: 'both', title: 'Schema keyword not analysed',
    why: 'The schema uses a keyword ContractLab does not compare (for example if/then/else or patternProperties) and it changed.', migrations: ['Review the change by hand.'] },
  { id: 'CL084', name: 'unresolved-reference', severity: 'review', group: 'Needs review', direction: 'both', title: 'Reference could not be resolved',
    why: 'A $ref points at a missing target, a remote URL (never fetched) or outside the contract directory.', migrations: ['Bundle remote references into the contract, or fix the reference.'] },
  { id: 'CL085', name: 'ambiguous-schema', severity: 'review', group: 'Needs review', direction: 'both', title: 'Ambiguous schema',
    why: 'The schema is internally ambiguous (conflicting allOf members, nullable without type in 3.0, unsatisfiable types).', migrations: ['Simplify the schema so its intent is explicit.'] },
  { id: 'CL086', name: 'server-url-changed', severity: 'warning', group: 'Needs review', direction: 'n/a', title: 'Server base path changed',
    why: 'Consumers that build URLs from the old base path will call the wrong URL.', migrations: ['Serve the old base path as an alias.'] },

  // ---- Consumer-derived (static)
  { id: 'CL100', name: 'consumer-request-invalid', severity: 'breaking', group: 'Consumers', direction: 'request', title: 'Consumer request no longer valid',
    why: 'A recorded consumer request does not satisfy the new contract.', migrations: ['See the schema findings for this operation.'] },
  { id: 'CL101', name: 'consumer-expectation-unguaranteed', severity: 'breaking', group: 'Consumers', direction: 'response', title: 'Consumer expectation no longer guaranteed',
    why: 'A consumer asserts something about a response that the new contract no longer promises.', migrations: ['See the schema findings for this field.'] },
  { id: 'CL102', name: 'consumer-operation-unknown', severity: 'review', group: 'Consumers', direction: 'n/a', title: 'Consumer interaction matches no operation',
    why: 'The interaction\'s method and path match no operation in the old contract, so its impact cannot be assessed.', migrations: ['Fix the interaction or the contract.'] },

  // ---- Runtime (observed)
  { id: 'CL200', name: 'runtime-regression', severity: 'breaking', group: 'Runtime', direction: 'response', title: 'Observed regression',
    why: 'The same request passed against the baseline service and failed against the candidate.', migrations: ['See the evidence: request, both responses and the failing assertions.'] },
  { id: 'CL201', name: 'runtime-contract-violation', severity: 'warning', group: 'Runtime', direction: 'response', title: 'Response does not match its own contract',
    why: 'The service returned data its contract does not allow; the contract or the implementation is wrong.', migrations: ['Fix the implementation, or document the behaviour in the contract.'] },
  { id: 'CL202', name: 'runtime-shape-changed', severity: 'warning', group: 'Runtime', direction: 'response', title: 'Observed response shape changed',
    why: 'Baseline and candidate returned differently shaped JSON for the same request (missing fields, type or null changes).', migrations: ['Check whether consumers read the changed fields.'] },
  { id: 'CL203', name: 'runtime-request-failed', severity: 'review', group: 'Runtime', direction: 'n/a', title: 'Request could not be completed',
    why: 'Timeout, connection error, oversized body or redirect; no conclusion can be drawn for this case.', migrations: ['Check the target is reachable and responsive.'] },
  { id: 'CL204', name: 'runtime-preexisting-failure', severity: 'info', group: 'Runtime', direction: 'response', title: 'Fails on both versions',
    why: 'The assertion fails on the baseline too, so it is not caused by this change.', migrations: [] },
  { id: 'CL205', name: 'runtime-status-changed', severity: 'breaking', group: 'Runtime', direction: 'response', title: 'Observed status code changed',
    why: 'Baseline and candidate returned different status codes for the same request.', migrations: ['Check whether consumers depend on the old status.'] },

  // ---- GraphQL (SDL; classification by graphql-js findSchemaChanges)
  { id: 'CL300', name: 'gql-type-removed', severity: 'breaking', group: 'GraphQL', direction: 'n/a', title: 'Type removed',
    why: 'Operations that select or reference the type no longer validate.', migrations: ['Keep the type and mark its fields `@deprecated` until consumers move.'] },
  { id: 'CL301', name: 'gql-type-kind-changed', severity: 'breaking', group: 'GraphQL', direction: 'n/a', title: 'Type kind changed',
    why: 'An object became an interface, input or scalar (or similar); selections and variables written for the old kind fail.', migrations: ['Introduce a new type and deprecate the old one.'] },
  { id: 'CL302', name: 'gql-union-member-removed', severity: 'breaking', group: 'GraphQL', direction: 'response', title: 'Type removed from union',
    why: 'Fragments on the removed member no longer validate, and clients lose data they selected.', migrations: ['Keep the member until consumers stop selecting it.'] },
  { id: 'CL303', name: 'gql-enum-value-removed', severity: 'breaking', group: 'GraphQL', direction: 'both', title: 'Enum value removed',
    why: 'Clients sending the value get validation errors; clients that rely on receiving it stop seeing it.', migrations: ['Deprecate the value with `@deprecated(reason:)` first.'] },
  { id: 'CL304', name: 'gql-required-input-field-added', severity: 'breaking', group: 'GraphQL', direction: 'request', title: 'Required input field added',
    why: 'Existing mutations do not send the field and are rejected.', migrations: ['Make the field nullable or give it a default value.'] },
  { id: 'CL305', name: 'gql-interface-removed', severity: 'breaking', group: 'GraphQL', direction: 'response', title: 'Implemented interface removed',
    why: 'Fragments on the interface stop matching this type.', migrations: ['Keep implementing the interface until consumers move.'] },
  { id: 'CL306', name: 'gql-field-removed', severity: 'breaking', group: 'GraphQL', direction: 'response', title: 'Field removed',
    why: 'Operations that select the field no longer validate.', migrations: ['Mark the field `@deprecated` and remove it after consumers have moved.'] },
  { id: 'CL307', name: 'gql-field-type-changed', severity: 'breaking', group: 'GraphQL', direction: 'both', title: 'Field or input type changed incompatibly',
    why: 'The field now returns (or accepts) a type existing operations do not expect, for example non-null to nullable on output or nullable to non-null on input.', migrations: ['Add a new field with the new type and deprecate the old one.'] },
  { id: 'CL308', name: 'gql-required-argument-added', severity: 'breaking', group: 'GraphQL', direction: 'request', title: 'Required argument added',
    why: 'Existing operations do not pass the argument and are rejected.', migrations: ['Make the argument nullable or give it a default value.'] },
  { id: 'CL309', name: 'gql-argument-removed', severity: 'breaking', group: 'GraphQL', direction: 'request', title: 'Argument removed',
    why: 'Operations that pass the argument no longer validate.', migrations: ['Keep accepting the argument and ignore it, marked `@deprecated`.'] },
  { id: 'CL310', name: 'gql-argument-type-changed', severity: 'breaking', group: 'GraphQL', direction: 'request', title: 'Argument type changed incompatibly',
    why: 'Values and variables typed for the old argument are rejected.', migrations: ['Add a new argument and deprecate the old one.'] },
  { id: 'CL311', name: 'gql-directive-removed', severity: 'breaking', group: 'GraphQL', direction: 'n/a', title: 'Directive removed',
    why: 'Operations that use the directive no longer validate.', migrations: ['Keep the directive until consumers stop using it.'] },
  { id: 'CL312', name: 'gql-directive-argument-removed', severity: 'breaking', group: 'GraphQL', direction: 'n/a', title: 'Directive argument removed',
    why: 'Operations that pass the argument no longer validate.', migrations: ['Keep the argument and ignore it.'] },
  { id: 'CL313', name: 'gql-directive-required-argument-added', severity: 'breaking', group: 'GraphQL', direction: 'n/a', title: 'Required directive argument added',
    why: 'Existing uses of the directive omit the argument.', migrations: ['Give the argument a default value.'] },
  { id: 'CL314', name: 'gql-directive-repeatable-removed', severity: 'breaking', group: 'GraphQL', direction: 'n/a', title: 'Directive no longer repeatable',
    why: 'Operations that repeat the directive no longer validate.', migrations: ['Keep the directive repeatable.'] },
  { id: 'CL315', name: 'gql-directive-location-removed', severity: 'breaking', group: 'GraphQL', direction: 'n/a', title: 'Directive location removed',
    why: 'Uses of the directive at that location no longer validate.', migrations: ['Keep the location.'] },
  { id: 'CL320', name: 'gql-enum-value-added', severity: 'warning', group: 'GraphQL', direction: 'response', title: 'Enum value added',
    why: 'Clients that switch exhaustively over the enum can meet a value they do not handle (the GraphQL equivalent of CL042).', migrations: ['Tell consumers before the value is returned, or only return it to clients that opt in.'] },
  { id: 'CL321', name: 'gql-union-member-added', severity: 'warning', group: 'GraphQL', direction: 'response', title: 'Type added to union',
    why: 'Clients without a fragment for the new member receive objects with only __typename.', migrations: ['Tell consumers to handle unknown __typename values.'] },
  { id: 'CL322', name: 'gql-optional-input-field-added', severity: 'info', group: 'GraphQL', direction: 'request', title: 'Optional input field added',
    why: 'Compatible: existing clients simply do not send it. graphql-js lists it as dangerous because the server sees a new default.', migrations: [] },
  { id: 'CL323', name: 'gql-optional-argument-added', severity: 'info', group: 'GraphQL', direction: 'request', title: 'Optional argument added',
    why: 'Compatible for existing operations.', migrations: [] },
  { id: 'CL324', name: 'gql-interface-added', severity: 'info', group: 'GraphQL', direction: 'response', title: 'Interface implemented',
    why: 'Usually compatible; fragments on the interface now also match this type.', migrations: [] },
  { id: 'CL325', name: 'gql-argument-default-changed', severity: 'warning', group: 'GraphQL', direction: 'request', title: 'Argument default changed',
    why: 'Clients that omit the argument now get different behaviour.', migrations: ['Keep the old default, or tell consumers to pass the value explicitly.'] },
  { id: 'CL326', name: 'gql-input-field-default-changed', severity: 'warning', group: 'GraphQL', direction: 'request', title: 'Input field default changed',
    why: 'Clients that omit the field now get different behaviour.', migrations: ['Keep the old default.'] },
  { id: 'CL330', name: 'gql-safe-change', severity: 'info', group: 'GraphQL', direction: 'n/a', title: 'Compatible schema change',
    why: 'Additions and other changes graphql-js classifies as safe.', migrations: [] },
  { id: 'CL340', name: 'gql-operation-invalid', severity: 'breaking', group: 'GraphQL', direction: 'request', title: 'Consumer operation no longer validates',
    why: 'A consumer operation that validated against the old schema fails validation against the new one. Reported as review when it was already invalid.', migrations: ['See the validation message; restore the field or argument, or update the consumer first.'] },
];

/** @type {Map<string, Rule>} */
export const RULE_BY_ID = new Map(RULES.map((r) => [r.id, r]));

/** @param {string} id */
export function rule(id) {
  const r = RULE_BY_ID.get(id);
  if (!r) throw new Error(`Unknown rule ${id}`);
  return r;
}
