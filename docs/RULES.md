# Compatibility rules

<!-- Generated from src/diff/rules.js by `npm run docs:rules`. Do not edit by hand; a test checks this file is current. -->

Every finding ContractLab reports carries one of these rule ids. Severities are defaults; change them per project with `rules.severity` in `contractlab.yaml` or `--severity CL042=breaking`.

## How direction is decided

- **Request** (the consumer writes, the provider reads): the new contract must accept everything the old one accepted. Narrowing is breaking; widening is compatible.
- **Response** (the provider writes, the consumer reads): everything the new contract allows must already have been allowed by the old one. Widening is breaking or a warning; narrowing is compatible.
- The same schema change can therefore be compatible in one place and breaking in another. Adding an enum value to a schema used for a query parameter and for a response field produces `CL039` (info) for the parameter and `CL042` for the response.
- `readOnly` properties are ignored in requests and `writeOnly` properties are ignored in responses.
- OpenAPI 3.0 `nullable: true` and 3.1/3.2 `type: [..., "null"]` are treated as the same thing. In 3.0, `nullable` only counts when `type` is set in the same schema (OpenAPI 3.0.4, Schema Object).
- `allOf` is merged before comparison. `oneOf`/`anyOf` are compared variant by variant when the number of variants is unchanged, and flagged for review (`CL080`) otherwise.

## Severity

| Severity | Meaning |
|---|---|
| breaking | Existing, correctly written consumers can fail. |
| review | ContractLab cannot decide; a person must look. |
| warning | Some consumers can fail, depending on how they were written. |
| info | Compatible change, recorded for the changelog. |

Consumer-aware escalation: `CL042` (new response enum value) becomes **breaking** when a consumer file asserts that field is `oneOf` a fixed list. `CL101` reports any consumer assertion that the old contract guaranteed and the new one does not.

## Operations

### CL001

**Operation removed** · `operation-removed` · default severity **breaking** · direction: n/a

Consumers calling this method and path will get 404/405 from the new version.

Migration options:

- Keep the operation and mark it `deprecated: true` until consumers have moved.
- Serve the old operation as a thin adapter over the new one.
- Publish the removal in a new major API version.

### CL002

**Operation added** · `operation-added` · default severity **info** · direction: n/a

New operations do not affect existing consumers.

### CL003

**Operation deprecated** · `operation-deprecated` · default severity **info** · direction: n/a

Deprecation is a signal, not a behaviour change.

Migration options:

- Tell affected consumers the removal date.

### CL004

**Path template parameter renamed** · `path-parameter-renamed` · default severity **info** · direction: n/a

Only the name inside {braces} changed; the URL a consumer sends is the same.

## Parameters

### CL010

**New required parameter** · `required-parameter-added` · default severity **breaking** · direction: request

Existing consumers do not send it, so the new version can reject their requests.

Migration options:

- Make the parameter optional with a server-side default.
- Accept requests without it for a transition period and log who omits it.

### CL011

**Parameter became required** · `parameter-became-required` · default severity **breaking** · direction: request

Consumers that omitted the optional parameter will be rejected.

Migration options:

- Keep it optional and apply a default.
- Find consumers that omit it (see affected consumers) before tightening.

### CL012

**Parameter became optional** · `parameter-became-optional` · default severity **info** · direction: request

Consumers that send it keep working.

### CL013

**Parameter removed** · `parameter-removed` · default severity **warning** · direction: request

Consumers may still send it. Most servers ignore unknown query and header parameters, so the request succeeds but the value no longer has an effect.

Migration options:

- Keep accepting the parameter and translate it to the new behaviour.
- Reject it explicitly with a clear 400 so consumers notice.

Assumptions:

- Assumes the server ignores unknown parameters rather than rejecting them.

### CL014

**Optional parameter added** · `optional-parameter-added` · default severity **info** · direction: request

Existing consumers do not send it and are unaffected.

### CL015

**Parameter serialization changed** · `parameter-serialization-changed` · default severity **review** · direction: request

`style`, `explode` or `content` changed, so the same value may be encoded differently on the wire.

Migration options:

- Accept both encodings during a transition period.

## Request body

### CL020

**Request body became required** · `request-body-became-required` · default severity **breaking** · direction: request

Consumers that send no body will be rejected.

Migration options:

- Keep the body optional and apply defaults.

### CL021

**Request media type no longer accepted** · `request-media-type-removed` · default severity **breaking** · direction: request

Consumers sending this Content-Type will receive 415.

Migration options:

- Keep accepting the old media type and convert it server-side.

### CL022

**Request media type added** · `request-media-type-added` · default severity **info** · direction: request

Additional accepted input does not affect existing consumers.

### CL023

**Request body removed** · `request-body-removed` · default severity **warning** · direction: request

Consumers may still send a body that is now ignored or rejected.

Migration options:

- Ignore the body explicitly and document it.

Assumptions:

- Assumes the server ignores an unexpected body.

## Request schema

### CL030

**Request field accepts fewer types** · `request-type-narrowed` · default severity **breaking** · direction: request

Values that were valid before are now rejected.

Migration options:

- Accept both types and normalise server-side.
- Add a new field with the new type and deprecate the old one.

### CL031

**Request field no longer accepts null** · `request-null-rejected` · default severity **breaking** · direction: request

Consumers that send null will be rejected.

Migration options:

- Keep accepting null and treat it as "not set".

### CL032

**Request enum value removed** · `request-enum-value-removed` · default severity **breaking** · direction: request

Consumers sending the removed value will be rejected.

Migration options:

- Keep accepting the old value and map it to its replacement.

### CL033

**Request property now required** · `request-property-required` · default severity **breaking** · direction: request

Consumers that omit it will be rejected.

Migration options:

- Keep it optional and default it server-side.

### CL034

**Request property removed** · `request-property-removed` · default severity **warning** · direction: request

Consumers may still send it; the value is silently ignored, which can lose data.

Migration options:

- Keep accepting the property and map it to its replacement.

Assumptions:

- Assumes unknown properties are ignored (additionalProperties is not false).

### CL035

**Request rejects properties it used to accept** · `request-additional-properties-rejected` · default severity **breaking** · direction: request

`additionalProperties: false` now rejects properties consumers send.

Migration options:

- Leave additionalProperties open, or list every property consumers send.

### CL036

**Request validation tightened** · `request-constraint-tightened` · default severity **breaking** · direction: request

A bound, length, item count, multipleOf or pattern now rejects values that were valid.

Migration options:

- Keep the old bound for existing consumers and enforce the new one only for new clients.

### CL037

**Request default changed** · `request-default-changed` · default severity **warning** · direction: request

Consumers that relied on the old default now get different behaviour without changing their request.

Migration options:

- Keep the old default; ask consumers to opt in to the new one explicitly.

### CL038

**Request field restricted to an enum** · `request-enum-introduced` · default severity **breaking** · direction: request

A free-form field now only accepts listed values.

Migration options:

- Accept unknown values and map them, or log them before enforcing the enum.

### CL039

**Request accepts more input** · `request-accepts-more` · default severity **info** · direction: request

Widening what the provider accepts is compatible.

## Response schema

### CL040

**Response field type changed** · `response-type-changed` · default severity **breaking** · direction: response

Consumers parse the old type; a new type can make them fail.

Migration options:

- Keep the old field and type; add a new field for the new representation.
- Serve the new type behind a new media type or API version.

### CL041

**Response field can now be null** · `response-became-nullable` · default severity **breaking** · direction: response

Consumers written against the old contract dereference the value without a null check.

Migration options:

- Keep the field non-null (use a sentinel or omit the object) and add a new nullable field.
- Ship the null-handling change to every consumer first (expand/contract), then make it nullable.

### CL042

**Response may contain a new enum value** · `response-enum-value-added` · default severity **warning** · direction: response

Consumers that switch over the value exhaustively or validate it strictly can fail on the new value.

Migration options:

- Only send the new value to consumers that opted in.
- Document a fallback for unknown values and confirm consumers implement it.

Assumptions:

- Escalated to breaking for a consumer that asserts the field is one of a fixed list of values.

### CL043

**Required response property removed** · `response-required-property-removed` · default severity **breaking** · direction: response

Consumers read a property the old contract guaranteed.

Migration options:

- Keep returning the property (deprecate it first).

### CL044

**Response property no longer guaranteed** · `response-property-became-optional` · default severity **breaking** · direction: response

The property was required and may now be missing.

Migration options:

- Keep it required; return an empty value instead of omitting it.

### CL045

**Optional response property removed** · `response-optional-property-removed` · default severity **warning** · direction: response

It was optional, but consumers that use it lose data silently.

Migration options:

- Deprecate the property before removing it.

### CL046

**Response property added** · `response-property-added` · default severity **info** · direction: response

Additive change. It becomes a warning when the old schema said `additionalProperties: false`, because strict consumers may reject unknown properties.

### CL047

**Response values may fall outside old bounds** · `response-constraint-loosened` · default severity **warning** · direction: response

A bound, length or pattern the consumer relied on was relaxed or removed.

Migration options:

- Keep the old bounds on this field; add a new field for wider values.

### CL048

**Format changed** · `format-changed` · default severity **warning** · direction: both

`format` changed; parsers keyed on it (dates, UUIDs, int64) may behave differently.

Migration options:

- Keep the old format and add a new field.

### CL049

**Response is more specific** · `response-narrowed` · default severity **info** · direction: response

The provider promises less variety than before; compatible for consumers.

### CL050

**Response may contain undeclared properties** · `response-additional-properties-allowed` · default severity **warning** · direction: response

The old contract said `additionalProperties: false`; strict consumers may reject extra properties.

Migration options:

- Add new properties only behind a new version for strict consumers.

## Responses

### CL060

**Success status code removed** · `success-status-removed` · default severity **breaking** · direction: response

Consumers checking for this exact status treat the new one as a failure.

Migration options:

- Keep returning the old status code.

### CL061

**Documented error status removed** · `error-status-removed` · default severity **warning** · direction: response

Consumers handling this error specifically will fall into their generic error path.

Migration options:

- Document what is returned instead.

### CL062

**New success status code** · `success-status-added` · default severity **warning** · direction: response

Consumers that check for one exact success code may treat the new one as an error.

Migration options:

- Return the new status only to consumers that ask for it (Prefer header or a new operation).

### CL063

**New error status code documented** · `error-status-added` · default severity **info** · direction: response

Consumers already need a generic error path; documenting a new error is compatible.

### CL064

**Response media type removed** · `response-media-type-removed` · default severity **breaking** · direction: response

Consumers that request or parse this media type will fail.

Migration options:

- Keep producing the old media type.

### CL065

**Response media type added** · `response-media-type-added` · default severity **info** · direction: response

Consumers keep receiving the media types they ask for.

Assumptions:

- Assumes the provider honours the Accept header.

### CL066

**Required response header removed or optional** · `required-response-header-removed` · default severity **breaking** · direction: response

Consumers read a header the old contract guaranteed.

Migration options:

- Keep sending the header.

### CL067

**Optional response header removed** · `optional-response-header-removed` · default severity **warning** · direction: response

Consumers that use the header lose it silently.

Migration options:

- Deprecate the header first.

## Authentication

### CL070

**Authentication now required** · `authentication-required` · default severity **breaking** · direction: request

Anonymous consumers will receive 401.

Migration options:

- Keep anonymous access for existing consumers and require auth for new clients.
- Issue credentials to every consumer before switching.

### CL071

**Accepted credentials changed** · `authentication-alternative-removed` · default severity **breaking** · direction: request

A way of authenticating that consumers used is no longer accepted.

Migration options:

- Accept both schemes during the migration.

### CL072

**Additional OAuth scopes required** · `authentication-scopes-added` · default severity **breaking** · direction: request

Existing tokens lack the new scopes and will receive 403.

Migration options:

- Grant the new scopes to existing clients before enforcing them.

### CL073

**Security scheme definition changed** · `security-scheme-changed` · default severity **breaking** · direction: request

The scheme type, HTTP scheme, or API-key name/location changed, so consumers send credentials the wrong way.

Migration options:

- Add a new scheme and accept both.

### CL074

**Authentication relaxed** · `authentication-relaxed` · default severity **info** · direction: request

More ways to authenticate (or none) is compatible.

## Needs review

### CL080

**oneOf / anyOf / not changed** · `composition-changed` · default severity **review** · direction: both

Whether a change to a composed schema is compatible depends on how variants overlap, which ContractLab does not decide.

Migration options:

- Check each variant by hand; add consumer examples covering each variant.

### CL081

**Regular expression changed** · `pattern-changed` · default severity **review** · direction: both

Deciding whether one regex accepts a subset of another is not done automatically.

Migration options:

- Add consumer examples with real values to test the new pattern.

### CL082

**Discriminator changed** · `discriminator-changed` · default severity **review** · direction: both

Polymorphic deserialisation in consumers depends on the discriminator property and mapping.

Migration options:

- Keep existing mapping values.

### CL083

**Schema keyword not analysed** · `unsupported-keyword` · default severity **review** · direction: both

The schema uses a keyword ContractLab does not compare (for example if/then/else or patternProperties) and it changed.

Migration options:

- Review the change by hand.

### CL084

**Reference could not be resolved** · `unresolved-reference` · default severity **review** · direction: both

A $ref points at a missing target, a remote URL (never fetched) or outside the contract directory.

Migration options:

- Bundle remote references into the contract, or fix the reference.

### CL085

**Ambiguous schema** · `ambiguous-schema` · default severity **review** · direction: both

The schema is internally ambiguous (conflicting allOf members, nullable without type in 3.0, unsatisfiable types).

Migration options:

- Simplify the schema so its intent is explicit.

### CL086

**Server base path changed** · `server-url-changed` · default severity **warning** · direction: n/a

Consumers that build URLs from the old base path will call the wrong URL.

Migration options:

- Serve the old base path as an alias.

## Consumers

### CL100

**Consumer request no longer valid** · `consumer-request-invalid` · default severity **breaking** · direction: request

A recorded consumer request does not satisfy the new contract.

Migration options:

- See the schema findings for this operation.

### CL101

**Consumer expectation no longer guaranteed** · `consumer-expectation-unguaranteed` · default severity **breaking** · direction: response

A consumer asserts something about a response that the new contract no longer promises.

Migration options:

- See the schema findings for this field.

### CL102

**Consumer interaction matches no operation** · `consumer-operation-unknown` · default severity **review** · direction: n/a

The interaction's method and path match no operation in the old contract, so its impact cannot be assessed.

Migration options:

- Fix the interaction or the contract.

## Runtime

### CL200

**Observed regression** · `runtime-regression` · default severity **breaking** · direction: response

The same request passed against the baseline service and failed against the candidate.

Migration options:

- See the evidence: request, both responses and the failing assertions.

### CL201

**Response does not match its own contract** · `runtime-contract-violation` · default severity **warning** · direction: response

The service returned data its contract does not allow; the contract or the implementation is wrong.

Migration options:

- Fix the implementation, or document the behaviour in the contract.

### CL202

**Observed response shape changed** · `runtime-shape-changed` · default severity **warning** · direction: response

Baseline and candidate returned differently shaped JSON for the same request (missing fields, type or null changes).

Migration options:

- Check whether consumers read the changed fields.

### CL203

**Request could not be completed** · `runtime-request-failed` · default severity **review** · direction: n/a

Timeout, connection error, oversized body or redirect; no conclusion can be drawn for this case.

Migration options:

- Check the target is reachable and responsive.

### CL204

**Fails on both versions** · `runtime-preexisting-failure` · default severity **info** · direction: response

The assertion fails on the baseline too, so it is not caused by this change.

### CL205

**Observed status code changed** · `runtime-status-changed` · default severity **breaking** · direction: response

Baseline and candidate returned different status codes for the same request.

Migration options:

- Check whether consumers depend on the old status.

## GraphQL

### CL300

**Type removed** · `gql-type-removed` · default severity **breaking** · direction: n/a

Operations that select or reference the type no longer validate.

Migration options:

- Keep the type and mark its fields `@deprecated` until consumers move.

### CL301

**Type kind changed** · `gql-type-kind-changed` · default severity **breaking** · direction: n/a

An object became an interface, input or scalar (or similar); selections and variables written for the old kind fail.

Migration options:

- Introduce a new type and deprecate the old one.

### CL302

**Type removed from union** · `gql-union-member-removed` · default severity **breaking** · direction: response

Fragments on the removed member no longer validate, and clients lose data they selected.

Migration options:

- Keep the member until consumers stop selecting it.

### CL303

**Enum value removed** · `gql-enum-value-removed` · default severity **breaking** · direction: both

Clients sending the value get validation errors; clients that rely on receiving it stop seeing it.

Migration options:

- Deprecate the value with `@deprecated(reason:)` first.

### CL304

**Required input field added** · `gql-required-input-field-added` · default severity **breaking** · direction: request

Existing mutations do not send the field and are rejected.

Migration options:

- Make the field nullable or give it a default value.

### CL305

**Implemented interface removed** · `gql-interface-removed` · default severity **breaking** · direction: response

Fragments on the interface stop matching this type.

Migration options:

- Keep implementing the interface until consumers move.

### CL306

**Field removed** · `gql-field-removed` · default severity **breaking** · direction: response

Operations that select the field no longer validate.

Migration options:

- Mark the field `@deprecated` and remove it after consumers have moved.

### CL307

**Field or input type changed incompatibly** · `gql-field-type-changed` · default severity **breaking** · direction: both

The field now returns (or accepts) a type existing operations do not expect, for example non-null to nullable on output or nullable to non-null on input.

Migration options:

- Add a new field with the new type and deprecate the old one.

### CL308

**Required argument added** · `gql-required-argument-added` · default severity **breaking** · direction: request

Existing operations do not pass the argument and are rejected.

Migration options:

- Make the argument nullable or give it a default value.

### CL309

**Argument removed** · `gql-argument-removed` · default severity **breaking** · direction: request

Operations that pass the argument no longer validate.

Migration options:

- Keep accepting the argument and ignore it, marked `@deprecated`.

### CL310

**Argument type changed incompatibly** · `gql-argument-type-changed` · default severity **breaking** · direction: request

Values and variables typed for the old argument are rejected.

Migration options:

- Add a new argument and deprecate the old one.

### CL311

**Directive removed** · `gql-directive-removed` · default severity **breaking** · direction: n/a

Operations that use the directive no longer validate.

Migration options:

- Keep the directive until consumers stop using it.

### CL312

**Directive argument removed** · `gql-directive-argument-removed` · default severity **breaking** · direction: n/a

Operations that pass the argument no longer validate.

Migration options:

- Keep the argument and ignore it.

### CL313

**Required directive argument added** · `gql-directive-required-argument-added` · default severity **breaking** · direction: n/a

Existing uses of the directive omit the argument.

Migration options:

- Give the argument a default value.

### CL314

**Directive no longer repeatable** · `gql-directive-repeatable-removed` · default severity **breaking** · direction: n/a

Operations that repeat the directive no longer validate.

Migration options:

- Keep the directive repeatable.

### CL315

**Directive location removed** · `gql-directive-location-removed` · default severity **breaking** · direction: n/a

Uses of the directive at that location no longer validate.

Migration options:

- Keep the location.

### CL320

**Enum value added** · `gql-enum-value-added` · default severity **warning** · direction: response

Clients that switch exhaustively over the enum can meet a value they do not handle (the GraphQL equivalent of CL042).

Migration options:

- Tell consumers before the value is returned, or only return it to clients that opt in.

### CL321

**Type added to union** · `gql-union-member-added` · default severity **warning** · direction: response

Clients without a fragment for the new member receive objects with only __typename.

Migration options:

- Tell consumers to handle unknown __typename values.

### CL322

**Optional input field added** · `gql-optional-input-field-added` · default severity **info** · direction: request

Compatible: existing clients simply do not send it. graphql-js lists it as dangerous because the server sees a new default.

### CL323

**Optional argument added** · `gql-optional-argument-added` · default severity **info** · direction: request

Compatible for existing operations.

### CL324

**Interface implemented** · `gql-interface-added` · default severity **info** · direction: response

Usually compatible; fragments on the interface now also match this type.

### CL325

**Argument default changed** · `gql-argument-default-changed` · default severity **warning** · direction: request

Clients that omit the argument now get different behaviour.

Migration options:

- Keep the old default, or tell consumers to pass the value explicitly.

### CL326

**Input field default changed** · `gql-input-field-default-changed` · default severity **warning** · direction: request

Clients that omit the field now get different behaviour.

Migration options:

- Keep the old default.

### CL330

**Compatible schema change** · `gql-safe-change` · default severity **info** · direction: n/a

Additions and other changes graphql-js classifies as safe.

### CL340

**Consumer operation no longer validates** · `gql-operation-invalid` · default severity **breaking** · direction: request

A consumer operation that validated against the old schema fails validation against the new one. Reported as review when it was already invalid.

Migration options:

- See the validation message; restore the field or argument, or update the consumer first.
