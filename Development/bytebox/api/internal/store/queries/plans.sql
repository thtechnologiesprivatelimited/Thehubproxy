-- name: ListPlans :many
SELECT * FROM plans ORDER BY sort_order;

-- name: GetPlan :one
SELECT * FROM plans WHERE id = $1 LIMIT 1;
