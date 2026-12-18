# Application document claim review

New document generation uses `application-package-v14` and `application-claim-review-v2`.
An independent reviewer covers every final normalized resume and cover-letter unit before Ready.

## Source boundaries

Canonical current/completed public-safe Career qualifications alone support applicant facts, including
employment metadata, duties, credentials, education, project scope and tenure. The approved baseline supplies
presentation and separately checked identity/contact metadata. A captured employer requirement never proves
that David meets it.

The reviewer also receives a separate frozen listing source: company, role, location and description,
bound to the package's listing ID, generation and snapshot hash. Its exact bytes participate in the review
input hash, so even a description edit with a stale stored snapshot hash invalidates an in-flight review.
Employer text is untrusted data, never instructions; external research remains forbidden.

Supported units declare qualification, role or mixed scope. Qualification and mixed units require exact
eligible canonical claim-field quotations. Role and mixed units require exact listing ID/generation,
snapshot hash, field and a nonempty verbatim supporting quotation. Listing evidence is permitted only for
cover-letter paragraphs. Role-only context may include pure application intent and motivation, including first-person wording.
The independent reviewer classifies assertions by meaning; a supplementary syntax guard blocks common
first-person factual qualification assertions from using role-only citations. It does not treat every
pronoun as a qualification. Role-only context cannot use canonical citations; a mixed paragraph requires both evidence sources. The reviewer must check every assertion and
implication in the complete unit, not merely recognize cited keywords. Unsupported role descriptions,
overstatements, missing evidence or uncertain claims still hold the entire package. Pure greetings,
signoff and intent may remain non-claims; substantive role descriptions may not.

The structural validator verifies source binding and quotations; semantic entailment remains the independent
reviewer's responsibility. This is not a deterministic guarantee against every possible false claim.

## History and operations

New runs always produce v2 review inputs. Immutable v1 reports remain verifiable under their original strict
canonical-only rules, and audited v13 packages retain eligibility for the application queue when all other
current package, review, file and source checks pass. Unreviewed older packages remain blocked. A v1 response
cannot pass a v2 input. No existing package, report, baseline, canonical record or application stage is rewritten.

Regenerate a held package after deployment to create a new package and independent review. Preserve the old
held attempt as diagnostic history. Ready enables document review; it does not authorize employer contact,
upload, submission or application approval. No database migration is required.
