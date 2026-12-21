# AWS job: scrape prices in the cloud

The third trigger for the same job (the others: Airflow on the PC, GitHub cron). It needs no PC.

```
EventBridge Scheduler  08:10, 11:10, 15:10, 18:10 Tbilisi (timezone Asia/Tbilisi)
  -> Lambda fuel-prices-update  (Python 3.12, arm64, 512 MB, eu-north-1)
       downloads scripts/ + data/ of main from GitHub, runs update_prices.py and build_history.py,
       commits data/prices.js + data/history.js in one commit "Update fuel prices <time> (Tbilisi, AWS)"
  -> CloudWatch alarm on Lambda errors -> SNS topic -> e-mail
```

- The scrapers are NOT in the zip: each run downloads them from `main`, so a scraper fix applies by itself.
  The zip only holds `lambda_function.py` + openpyxl (hash-pinned from `scripts/requirements.txt`).
  Rebuild and redeploy only when `aws/lambda_function.py` or `scripts/requirements.txt` changes.
- Token: fine-grained GitHub token (repo `fuel_prices` only, **Contents: Read and write**), stored as the SSM
  SecureString `fuel-prices_github-token`. **It expires** (set 1 year): the job then fails, the alarm e-mails, renew
  it in GitHub and paste it into the same parameter (Systems Manager -> Parameter Store -> Edit).
- Cost: far inside the always-free tier (about 120 runs a month, ~1.5 min each).
- **Rompetrol is not readable from AWS** (its site, behind Cloudflare, answers 403 to cloud addresses; GitHub's runners
  hit the same wall now and then). The job keeps Rompetrol's last good prices (a warning, run stays green) and
  Airflow / the GitHub Action refresh them. If none of the three reads it for 24 h the run goes red and the alarm mails.
- **Wissol's history API times out from AWS** too: the existing fallback applies (same as on GitHub).
- Set-up facts: region eu-north-1 (Stockholm; the AWS project is fixed to it), token parameter `fuel-prices_github-token`,
  e-mail address and region in the git-ignored `aws/.env` (copy `aws/.env.example`). Never put the account id or e-mail in a tracked file.
- Not watched: a schedule that never fires. Check the commit history if the site looks stale.

## One-time setup (Git Bash on Windows; run `export MSYS_NO_PATHCONV=1` first, or it rewrites `/aws/...` paths)

```bash
set -a; source aws/.env; set +a                         # ALERT_EMAIL, AWS_REGION (aws/.env is git-ignored)
ACCT=$(aws sts get-caller-identity --query Account --output text)
python aws/build.py                                   # -> aws/function.zip

# 1. role the function runs as: write logs + read ONE parameter
aws iam create-role --role-name fuel-prices-lambda --assume-role-policy-document \
  '{"Version":"2012-10-17","Statement":[{"Effect":"Allow","Principal":{"Service":"lambda.amazonaws.com"},"Action":"sts:AssumeRole"}]}'
aws iam attach-role-policy --role-name fuel-prices-lambda \
  --policy-arn arn:aws:iam::aws:policy/service-role/AWSLambdaBasicExecutionRole
aws iam put-role-policy --role-name fuel-prices-lambda --policy-name read-github-token --policy-document \
  "{\"Version\":\"2012-10-17\",\"Statement\":[{\"Effect\":\"Allow\",\"Action\":\"ssm:GetParameter\",\"Resource\":\"arn:aws:ssm:$AWS_REGION:$ACCT:parameter/fuel-prices_github-token\"}]}"

# 2. the function (wait ~10 s after the role exists), no automatic retries, logs kept 30 days
aws lambda create-function --function-name fuel-prices-update --runtime python3.12 --architectures arm64 \
  --handler lambda_function.handler --memory-size 512 --timeout 900 \
  --role arn:aws:iam::$ACCT:role/fuel-prices-lambda --zip-file fileb://aws/function.zip \
  --environment 'Variables={REPO=lukatcheishvili/fuel_prices,BRANCH=main}'
aws lambda put-function-event-invoke-config --function-name fuel-prices-update --maximum-retry-attempts 0
aws logs create-log-group --log-group-name /aws/lambda/fuel-prices-update
aws logs put-retention-policy --log-group-name /aws/lambda/fuel-prices-update --retention-in-days 30

# 3. the schedule: role that may invoke only this function, then the cron in Tbilisi time
aws iam create-role --role-name fuel-prices-scheduler --assume-role-policy-document \
  '{"Version":"2012-10-17","Statement":[{"Effect":"Allow","Principal":{"Service":"scheduler.amazonaws.com"},"Action":"sts:AssumeRole"}]}'
aws iam put-role-policy --role-name fuel-prices-scheduler --policy-name invoke-function --policy-document \
  "{\"Version\":\"2012-10-17\",\"Statement\":[{\"Effect\":\"Allow\",\"Action\":\"lambda:InvokeFunction\",\"Resource\":\"arn:aws:lambda:$AWS_REGION:$ACCT:function:fuel-prices-update\"}]}"
aws scheduler create-schedule --name fuel-prices-update --schedule-expression "cron(10 8,11,15,18 * * ? *)" \
  --schedule-expression-timezone Asia/Tbilisi --flexible-time-window Mode=OFF \
  --target "{\"Arn\":\"arn:aws:lambda:$AWS_REGION:$ACCT:function:fuel-prices-update\",\"RoleArn\":\"arn:aws:iam::$ACCT:role/fuel-prices-scheduler\",\"RetryPolicy\":{\"MaximumRetryAttempts\":0}}"

# 4. failure e-mail (confirm the subscription in the mail AWS sends)
TOPIC=$(aws sns create-topic --name fuel-prices-alerts --query TopicArn --output text)
aws sns subscribe --topic-arn $TOPIC --protocol email --notification-endpoint "$ALERT_EMAIL"
aws cloudwatch put-metric-alarm --alarm-name fuel-prices-update-errors --namespace AWS/Lambda --metric-name Errors \
  --dimensions Name=FunctionName,Value=fuel-prices-update --statistic Sum --period 300 --evaluation-periods 1 \
  --threshold 1 --comparison-operator GreaterThanOrEqualToThreshold --treat-missing-data notBreaching \
  --alarm-actions $TOPIC
```

## Everyday commands

```bash
# run now (waits for the result; output in out.json, log below)
aws lambda invoke --function-name fuel-prices-update --cli-read-timeout 900 out.json
aws logs tail /aws/lambda/fuel-prices-update --since 15m

# redeploy after changing lambda_function.py or requirements.txt
python aws/build.py && aws lambda update-function-code --function-name fuel-prices-update --zip-file fileb://aws/function.zip

# test against another branch instead of main
aws lambda update-function-configuration --function-name fuel-prices-update \
  --environment 'Variables={REPO=lukatcheishvili/fuel_prices,BRANCH=aws-test}'

```

Pause / resume the schedule: console -> EventBridge -> Scheduler -> schedules -> fuel-prices-update -> Disable / Enable.

## Undo everything

`aws scheduler delete-schedule --name fuel-prices-update`, `aws lambda delete-function --function-name fuel-prices-update`,
`aws cloudwatch delete-alarms --alarm-names fuel-prices-update-errors`, `aws sns delete-topic --topic-arn <arn>`,
`aws logs delete-log-group --log-group-name /aws/lambda/fuel-prices-update`, delete both IAM roles (detach/delete their
policies first) and the parameter `fuel-prices_github-token`. Revoke the token in GitHub.
