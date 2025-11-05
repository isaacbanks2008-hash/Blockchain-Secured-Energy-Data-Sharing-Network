(define-constant ERR-NOT-AUTHORIZED u100)
(define-constant ERR-INVALID-REGION u101)
(define-constant ERR-INVALID-DATA u102)
(define-constant ERR-ACCESS-DENIED u103)
(define-constant ERR-REQUEST-NOT-FOUND u104)
(define-constant ERR-ALREADY-PROCESSED u105)
(define-constant ERR-INVALID-WEIGHT u106)
(define-constant ERR-INSUFFICIENT-DATA u107)
(define-constant ERR-OPTIMIZATION-FAILED u108)
(define-constant ERR-INVALID-LOAD u109)
(define-constant ERR-REGION-NOT-REGISTERED u110)
(define-constant ERR-DUPLICATE-REGION u111)

(define-data-var next-request-id uint u0)
(define-data-var min-regions uint u2)
(define-data-var max-regions uint u10)
(define-data-var optimization-fee uint u500)
(define-data-var admin principal (principal 'SP000000000000000000002Q6VF78))

(define-map regions
  uint
  {
    utility: principal,
    capacity-mw: uint,
    current-load-mw: uint,
    forecast-load-mw: uint,
    timestamp: uint,
    active: bool
  }
)

(define-map region-ids-by-utility principal uint)

(define-map optimization-requests
  uint
  {
    requester: principal,
    region-ids: (list 10 uint),
    timestamp: uint,
    status: (string-ascii 20),
    total-surplus: uint,
    total-deficit: uint,
    reroute-plan: (list 10 {from: uint, to: uint, amount: uint})
  }
)

(define-map access-grants
  {granter: principal, grantee: principal}
  (list 10 uint)
)

(define-read-only (get-region (region-id uint))
  (map-get? regions region-id)
)

(define-read-only (get-request (request-id uint))
  (map-get? optimization-requests request-id)
)

(define-read-only (get-region-id-by-utility (utility principal))
  (map-get? region-ids-by-utility utility)
)

(define-read-only (has-access (granter principal) (grantee principal) (region-id uint))
  (let ((grants (default-to (list) (map-get? access-grants {granter: granter, grantee: grantee}))))
    (is-some (index-of grants region-id))
  )
)

(define-private (validate-region-id (id uint))
  (if (and (>= id u0) (< id u10000)) (ok true) (err ERR-INVALID-REGION))
)

(define-private (validate-load (load uint))
  (if (<= load u100000) (ok true) (err ERR-INVALID-LOAD))
)

(define-private (validate-weight (weight uint))
  (if (and (>= weight u0) (<= weight u100)) (ok true) (err ERR-INVALID-WEIGHT))
)

(define-private (is-admin)
  (is-eq tx-sender (var-get admin))
)

(define-public (register-region (capacity-mw uint) (current-load-mw uint) (forecast-load-mw uint))
  (let (
        (utility tx-sender)
        (existing-id (map-get? region-ids-by-utility utility))
        (region-id (default-to u0 existing-id))
      )
    (asserts! (is-none existing-id) (err ERR-DUPLICATE-REGION))
    (try! (validate-load capacity-mw))
    (try! (validate-load current-load-mw))
    (try! (validate-load forecast-load-mw))
    (let ((new-id (if (is-some existing-id) (unwrap! existing-id (err ERR-INVALID-REGION)) (+ (var-get next-request-id) u1000))))
      (map-set regions new-id
        {
          utility: utility,
          capacity-mw: capacity-mw,
          current-load-mw: current-load-mw,
          forecast-load-mw: forecast-load-mw,
          timestamp: block-height,
          active: true
        }
      )
      (map-set region-ids-by-utility utility new-id)
      (ok new-id)
    )
  )
)

(define-public (update-region-load (region-id uint) (current-load-mw uint) (forecast-load-mw uint))
  (let ((region (unwrap! (map-get? regions region-id) (err ERR-REGION-NOT-REGISTERED))))
    (asserts! (is-eq (get utility region) tx-sender) (err ERR-NOT-AUTHORIZED))
    (try! (validate-load current-load-mw))
    (try! (validate-load forecast-load-mw))
    (map-set regions region-id
      (merge region {
        current-load-mw: current-load-mw,
        forecast-load-mw: forecast-load-mw,
        timestamp: block-height
      })
    )
    (ok true)
  )
)

(define-public (grant-access (grantee principal) (region-ids (list 10 uint)))
  (let ((current (default-to (list) (map-get? access-grants {granter: tx-sender, grantee: grantee}))))
    (fold grant-access-iter region-ids (ok current))
  )
)

(define-private (grant-access-iter (region-id uint) (prev (response (list 10 uint) uint)))
  (match prev
    grants
      (begin
        (try! (validate-region-id region-id))
        (let ((region (unwrap! (map-get? regions region-id) (err ERR-REGION-NOT-REGISTERED))))
          (asserts! (is-eq (get utility region) tx-sender) (err ERR-NOT-AUTHORIZED))
          (let ((new-grants (if (is-some (index-of grants region-id)) grants (append grants region-id))))
            (map-set access-grants {granter: tx-sender, grantee: grantee} new-grants)
            (ok new-grants)
          )
        )
      )
    err (err err)
  )
)

(define-public (request-optimization (region-ids (list 10 uint)))
  (let (
        (request-id (+ (var-get next-request-id) u1))
        (requester tx-sender)
      )
    (try! (validate-region-list region-ids requester))
    (map-set optimization-requests request-id
      {
        requester: requester,
        region-ids: region-ids,
        timestamp: block-height,
        status: "pending",
        total-surplus: u0,
        total-deficit: u0,
        reroute-plan: (list)
      }
    )
    (var-set next-request-id request-id)
    (try! (stx-transfer? (var-get optimization-fee) tx-sender (var-get admin)))
    (print {event: "optimization-requested", id: request-id})
    (ok request-id)
  )
)

(define-private (validate-region-list (region-ids (list 10 uint)) (requester principal))
  (let (
        (len (len region-ids))
      )
    (asserts! (and (>= len (var-get min-regions)) (<= len (var-get max-regions))) (err ERR-INSUFFICIENT-DATA))
    (fold check-region-access region-ids (ok true))
  )
)

(define-private (check-region-access (region-id uint) (prev (response bool uint)))
  (match prev
    ok
      (let ((region (unwrap! (map-get? regions region-id) (err ERR-REGION-NOT-REGISTERED))))
        (asserts! (get active region) (err ERR-REGION-NOT-REGISTERED))
        (asserts!
          (or
            (is-eq (get utility region) tx-sender)
            (has-access (get utility region) tx-sender region-id)
          )
          (err ERR-ACCESS-DENIED)
        )
        (ok true)
      )
    err (err err)
  )
)

(define-public (execute-optimization (request-id uint))
  (let ((request (unwrap! (map-get? optimization-requests request-id) (err ERR-REQUEST-NOT-FOUND))))
    (asserts! (is-eq (get status request) "pending") (err ERR-ALREADY-PROCESSED))
    (let (
          (results (fold aggregate-region-data (get region-ids request) {
              surplus: u0,
              deficit: u0,
              regions: (list),
              loads: (list)
            }))
          (surplus (get surplus results))
          (deficit (get deficit results))
          (plan (compute-reroute-plan (get regions results) (get loads results)))
        )
      (map-set optimization-requests request-id
        (merge request {
          status: "completed",
          total-surplus: surplus,
          total-deficit: deficit,
          reroute-plan: plan
        })
      )
      (print {event: "optimization-completed", id: request-id, surplus: surplus, deficit: deficit})
      (ok {surplus: surplus, deficit: deficit, plan: plan})
    )
  )
)

(define-private (aggregate-region-data (region-id uint) (acc {
      surplus: uint,
      deficit: uint,
      regions: (list 10 uint),
      loads: (list 10 {id: uint, excess: int})
    }))
  (let ((region (unwrap! (map-get? regions region-id) acc)))
    (let (
          (excess (- (get current-load-mw region) (get forecast-load-mw region)))
          (new-surplus (if (> excess 0) (+ (get surplus acc) (to-uint excess)) (get surplus acc)))
          (new-deficit (if (< excess 0) (+ (get deficit acc) (to-uint (- excess))) (get deficit acc)))
          (new-regions (append (get regions acc) region-id))
          (new-loads (append (get loads acc) {id: region-id, excess: excess}))
        )
      {
        surplus: new-surplus,
        deficit: new-deficit,
        regions: new-regions,
        loads: new-loads
      }
    )
  )
)

(define-private (compute-reroute-plan (region-ids (list 10 uint)) (load-data (list 10 {id: uint, excess: int})))
  (let ((plan (list)))
    (fold match-surplus-deficit load-data {plan: plan, remaining: load-data})
  )
)

(define-private (match-surplus-deficit (entry {id: uint, excess: int}) (state {plan: (list 10 {from: uint, to: uint, amount: uint}), remaining: (list 10 {id: uint, excess: int})}))
  (if (<= (get excess entry) 0)
      state
      (fold try-route-surplus (filter-deficit (get remaining state)) (merge state {current-from: (get id entry), current-amount: (to-uint (get excess entry))}))
  )
)

(define-private (filter-deficit (entries (list 10 {id: uint, excess: int})))
  (filter (lambda (e) (< (get excess e) 0)) entries)
)

(define-private (try-route-surplus (deficit-entry {id: uint, excess: int}) (state {
      plan: (list 10 {from: uint, to: uint, amount: uint}),
      current-from: uint,
      current-amount: uint
    }))
  (if (or (<= (get current-amount state) u0) (>= (get excess deficit-entry) 0))
      state
      (let (
            (transfer-amount (min (get current-amount state) (to-uint (- (get excess deficit-entry)))))
            (new-plan (append (get plan state) {from: (get current-from state), to: (get id deficit-entry), amount: transfer-amount}))
            (new-amount (- (get current-amount state) transfer-amount))
          )
        {
          plan: new-plan,
          current-from: (get current-from state),
          current-amount: new-amount
        }
      )
  )
)

(define-public (set-admin (new-admin principal))
  (begin
    (asserts! (is-admin) (err ERR-NOT-AUTHORIZED))
    (var-set admin new-admin)
    (ok true)
  )
)

(define-public (set-optimization-fee (new-fee uint))
  (begin
    (asserts! (is-admin) (err ERR-NOT-AUTHORIZED))
    (var-set optimization-fee new-fee)
    (ok true)
  )
)