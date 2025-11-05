;; DataSubmission.clar
(define-constant ERR-NOT-AUTHORIZED u200)
(define-constant ERR-REGION-NOT-FOUND u201)
(define-constant ERR-INVALID-HASH u202)
(define-constant ERR-INVALID-TIMESTAMP u203)
(define-constant ERR-SUBMISSION-EXISTS u204)
(define-constant ERR-DATA-EXPIRED u205)
(define-constant ERR-INVALID-INTERVAL u206)
(define-constant ERR-ORACLE-REQUIRED u207)

(define-data-var submission-nonce uint u0)
(define-data-var data-retention-period uint u144)
(define-data-var submission-interval uint u6)
(define-data-var oracle-principal principal 'SP000000000000000000002Q6VF78)

(define-map submissions
  { region-id: uint, block-height: uint }
  {
    data-hash: (buff 32),
    submitted-by: principal,
    timestamp: uint,
    verified: bool,
    confidence-score: uint
  }
)

(define-map latest-submission uint { block-height: uint, data-hash: (buff 32) })

(define-read-only (get-submission (region-id uint) (block-height uint))
  (map-get? submissions { region-id: region-id, block-height: block-height })
)

(define-read-only (get-latest-submission (region-id uint))
  (map-get? latest-submission region-id)
)

(define-read-only (is-oracle)
  (is-eq tx-sender (var-get oracle-principal))
)

(define-private (validate-hash (hash (buff 32)))
  (if (is-eq (len hash) u32) (ok true) (err ERR-INVALID-HASH))
)

(define-private (validate-interval (current uint) (last uint))
  (if (>= (- current last) (var-get submission-interval)) (ok true) (err ERR-INVALID-INTERVAL))
)

(define-public (submit-data (region-id uint) (data-hash (buff 32)) (block-height uint))
  (let (
        (sender tx-sender)
        (existing-region (contract-call? .OptimizationEngine get-region region-id))
        (latest (map-get? latest-submission region-id))
      )
    (asserts! (is-some existing-region) (err ERR-REGION-NOT-FOUND))
    (asserts! (is-eq (get utility (unwrap! existing-region (err ERR-REGION-NOT-FOUND))) sender) (err ERR-NOT-AUTHORIZED))
    (try! (validate-hash data-hash))
    (asserts! (<= block-height (+ block-height (var-get data-retention-period))) (err ERR-DATA-EXPIRED))
    (match latest
      last-sub
        (try! (validate-interval block-height (get block-height last-sub)))
      (begin true)
    )
    (let ((key { region-id: region-id, block-height: block-height }))
      (asserts! (is-none (map-get? submissions key)) (err ERR-SUBMISSION-EXISTS))
      (map-set submissions key
        {
          data-hash: data-hash,
          submitted-by: sender,
          timestamp: block-height,
          verified: false,
          confidence-score: u0
        }
      )
      (map-set latest-submission region-id { block-height: block-height, data-hash: data-hash })
      (var-set submission-nonce (+ (var-get submission-nonce) u1))
      (print { event: "data-submitted", region-id: region-id, block: block-height, hash: data-hash })
      (ok true)
    )
  )
)

(define-public (verify-submission (region-id uint) (block-height uint) (confidence-score uint))
  (begin
    (asserts! (is-oracle) (err ERR-ORACLE-REQUIRED))
    (let ((submission (unwrap! (map-get? submissions { region-id: region-id, block-height: block-height }) (err ERR-REGION-NOT-FOUND))))
      (asserts! (not (get verified submission)) (err ERR-NOT-AUTHORIZED))
      (asserts! (<= confidence-score u100) (err ERR-INVALID-HASH))
      (map-set submissions { region-id: region-id, block-height: block-height }
        (merge submission { verified: true, confidence-score: confidence-score })
      )
      (print { event: "data-verified", region-id: region-id, block: block-height, score: confidence-score })
      (ok true)
    )
  )
)

(define-public (set-oracle (new-oracle principal))
  (let ((current (var-get oracle-principal)))
    (asserts! (is-eq tx-sender current) (err ERR-NOT-AUTHORIZED))
    (var-set oracle-principal new-oracle)
    (ok true)
  )
)

(define-public (set-retention-period (blocks uint))
  (begin
    (asserts! (is-oracle) (err ERR-ORACLE-REQUIRED))
    (asserts! (> blocks u0) (err ERR-INVALID-TIMESTAMP))
    (var-set data-retention-period blocks)
    (ok true)
  )
)

(define-public (set-submission-interval (blocks (blocks uint))
  (begin
    (asserts! (is-oracle) (err ERR-ORACLE-REQUIRED))
    (asserts! (>= blocks u1) (err ERR-INVALID-INTERVAL))
    (var-set submission-interval blocks)
    (ok true)
  )
))