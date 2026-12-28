# Input is the paginated list of issue comments from gh api --slurp.
[.[][] | select(.user.id == 199175422 and .user.type == "Bot")
 | select(.body | startswith("<!-- codex-pull-request-review-summary -->"))]
| max_by(.id)
| if . == null then "waiting" else
    (.body | split("\n")[1] | rtrimstr("\r")
     | select(startswith("<!-- codex-review-state:v1 ") and endswith(" -->"))
     | ltrimstr("<!-- codex-review-state:v1 ") | rtrimstr(" -->")
     | fromjson | .code_review) as $review
    | if $review.commit_sha != $sha or $review.status != "completed" then "waiting"
      elif $review.has_any_findings == false and $review.has_unresolved_findings == false then "clean"
      else "blocked" end
  end
