;; AccessControl.clar
(define-constant ERR-NOT-AUTHORIZED u300)
(define-constant ERR-REGION-NOT-FOUND u301)
(define-constant ERR-ALREADY-GRANTED u302)
(define-constant ERR-GRANT-NOT-FOUND u303)
(define-constant ERR-INVALID-REGION-LIST u304)
(define-constant ERR-SELF-GRANT u305)
(define-constant ERR-EXPIRED-GRANT u306)

(define-data-var grant-nonce uint u0)
(define-data-var default-grant-duration uint u525600)
(define-data-var admin principal 'SP000000000000000000002Q6VF78)

(define-map access-grants
  { granter: principal, grantee: principal, region-id: uint }
  {
    granted-at: uint,
    expires-at: uint,
    revoked: bool,
    grantor-nonce: uint
  }
)

(define-map grantee-regions
  { grantee: principal, granter: principal }
  (list 50 uint)
)

(define-read-only (get-grant (granter principal) (grantee principal) (region-id uint))
  (map-get? access-grants { granter: granter, grantee: grantee, region-id: region-id })
)

(define-read-only (get-grantee-regions (grantee principal) (granter principal))
  (default-to (list) (map-get? grantee-regions { grantee: grantee, granter: granter }))
)

(define-read-only (has-active-access (granter principal) (grantee principal) (region-id uint))
  (match (map-get? access-grants { granter: granter, grantee: grantee, region-id: region-id })
    grant
      (and
        (not (get revoked grant))
        (>= (get expires-at grant) block-height)
      )
    false
  )
)

(define-private (is-admin)
  (is-eq tx-sender (var-get admin))
)

(define-private (validate-region-exists (region-id uint))
  (is-some (contract-call? .OptimizationEngine get-region region-id))
)

(define-private (validate-region-list (region-ids (list 50 uint)))
  (fold check-region-exists region-ids (ok true))
)

(define-private (check-region-exists (region-id uint) (prev (response bool uint)))
  (match prev
    ok (if (validate-region-exists region-id) (ok true) (err ERR-REGION-NOT-FOUND))
    err (err err)
  )
)

(define-public (grant-access (grantee principal) (region-ids (list 50 uint)) (duration-blocks uint))
  (let (
        (granter tx-sender)
        (expires-at (+ block-height duration-blocks))
        (current-nonce (var-get grant-nonce))
      )
    (asserts! (not (is-eq granter grantee)) (err ERR-SELF-GRANT))
    (try! (validate-region-list region-ids))
    (fold grant-region-iter region-ids (ok current-nonce))
  )
)

(define-private (grant-region-iter (region-id uint) (prev-nonce (response uint uint)))
  (match prev-nonce
    nonce
      (let ((existing (map-get? access-grants { granter: tx-sender, grantee: grantee, region-id: region-id })))
        (asserts! (or (is-none existing) (get revoked (unwrap! existing (err u0)))) (err ERR-ALREADY-GRANTED))
        (let ((expires-at (+ block-height (var-get default-grant-duration))))
          (map-set access-grants
            { granter: tx-sender, grantee: grantee, region-id: region-id }
            {
              granted-at: block-height,
              expires-at: expires-at,
              revoked: false,
              grantor-nonce: nonce
            }
          )
          (let ((current-list (get-grantee-regions grantee tx-sender)))
            (map-set grantee-regions
              { grantee: grantee, granter: tx-sender }
              (unwrap! (as-max-len? (append current-list region-id) u50) (err ERR-INVALID-REGION-LIST))
            )
          )
          (var-set grant-nonce (+ nonce u1))
          (print { event: "access-granted", granter: tx-sender, grantee: grantee, region: region-id, expires: expires-at })
          (ok (+ nonce u1))
        )
      )
    err (err err)
  )
)

(define-public (grant-access-with-duration (grantee principal) (region-ids (list 50 uint)) (duration-blocks uint))
  (let ((expires-at (+ block-height duration-blocks)))
    (asserts! (> duration-blocks u0) (err ERR-INVALID-REGION-LIST))
    (try! (validate-region-list region-ids))
    (fold grant-with-duration-iter region-ids (ok (var-get grant-nonce)))
  )
)

(define-private (grant-with-duration-iter (region-id uint) (prev-nonce (response uint uint)))
  (match prev-nonce
    nonce
      (let ((existing (map-get? access-grants { granter: tx-sender, grantee: grantee, region-id: region-id })))
        (asserts! (or (is-none existing) (get revoked (unwrap! existing (err u0)))) (err ERR-ALREADY-GRANTED))
        (map-set access-grants
          { granter: tx-sender, grantee: grantee, region-id: region-id }
          {
            granted-at: block-height,
            expires-at: (+ block-height duration-blocks),
            revoked: false,
            grantor-nonce: nonce
          }
        )
        (let ((current-list (get-grantee-regions grantee tx-sender)))
          (map-set grantee-regions
            { grantee: grantee, granter: tx-sender }
            (unwrap! (as-max-len? (append current-list region-id) u50) (err ERR-INVALID-REGION-LIST))
          )
        )
        (var-set grant-nonce (+ nonce u1))
        (print { event: "access-granted-custom", granter: tx-sender, grantee: grantee, region: region-id, expires: (+ block-height duration-blocks) })
        (ok (+ nonce u1))
      )
    err (err err)
  )
)

(define-public (revoke-access (grantee principal) (region-id uint))
  (let ((grant (unwrap! (map-get? access-grants { granter: tx-sender, grantee: grantee, region-id: region-id }) (err ERR-GRANT-NOT-FOUND))))
    (asserts! (not (get revoked grant)) (err ERR-GRANT-NOT-FOUND))
    (asserts! (is-eq (get granter (get-grant tx-sender grantee region-id)) tx-sender) (err ERR-NOT-AUTHORIZED))
    (map-set access-grants
      { granter: tx-sender, grantee: grantee, region-id: region-id }
      (merge grant { revoked: true })
    )
    (let ((current-list (get-grantee-regions grantee tx-sender)))
      (map-set grantee-regions
        { grantee: grantee, granter: tx-sender }
        (filter (lambda (id) (not (is-eq id region-id))) current-list)
      )
    )
    (print { event: "access-revoked", granter: tx-sender, grantee: grantee, region: region-id })
    (ok true)
  )
)

(define-public (revoke-all-access (grantee principal))
  (let ((regions (get-grantee-regions grantee tx-sender)))
    (fold revoke-region-iter regions (ok true))
  )
)

(define-private (revoke-region-iter (region-id uint) (prev (response bool uint)))
  (match prev
    ok
      (match (map-get? access-grants { granter: tx-sender, grantee: grantee, region-id: region-id })
        grant
          (begin
            (map-set access-grants
              { granter: tx-sender, grantee: grantee, region-id: region-id }
              (merge grant { revoked: true })
            )
            (ok true)
          )
        (ok true)
      )
    err (err err)
  )
)

(define-public (set-default-grant-duration (blocks uint))
  (begin
    (asserts! (is-admin) (err ERR-NOT-AUTHORIZED))
    (asserts! (> blocks u0) (err ERR-INVALID-REGION-LIST))
    (var-set default-grant-duration blocks)
    (ok true)
  )
)

(define-public (set-admin (new-admin principal))
  (begin
    (asserts! (is-admin) (err ERR-NOT-AUTHORIZED))
    (var-set admin new-admin)
    (ok true)
  )
)