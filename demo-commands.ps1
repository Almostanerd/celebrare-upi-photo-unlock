param(
  [Parameter(Mandatory=$true)]
  [ValidateSet("valid", "duplicate", "spoofed", "late-kavya")]
  [string]$Step
)

switch ($Step) {
  "valid" {
    $email = @"
From: alerts@hdfcbank.net
To: arjun@pay.celebrare-events.in
Subject: Credit Alert: Rs. 150.00 credited via UPI
Message-ID: <demo-valid-101@hdfcbank.net>
Authentication-Results: mx.cloudflare.net; dkim=pass header.d=hdfcbank.net; spf=pass smtp.mailfrom=hdfcbank.net; dmarc=pass

Dear Customer, Rs. 150.00 has been credited to your account linked to arjun.frames@okaxis via UPI Ref 551122334455.
"@
    Invoke-RestMethod -Method Post -Uri "http://127.0.0.1:8787/cdn-cgi/handler/email?from=alerts@hdfcbank.net&to=arjun@pay.celebrare-events.in" -ContentType "message/rfc822" -Body $email
  }

  "duplicate" {
    $email = @"
From: alerts@hdfcbank.net
To: arjun@pay.celebrare-events.in
Subject: Credit Alert: Rs. 150.00 credited via UPI
Message-ID: <demo-valid-101@hdfcbank.net>
Authentication-Results: mx.cloudflare.net; dkim=pass header.d=hdfcbank.net; spf=pass smtp.mailfrom=hdfcbank.net; dmarc=pass

Dear Customer, Rs. 150.00 has been credited to your account linked to arjun.frames@okaxis via UPI Ref 551122334455.
"@
    Invoke-RestMethod -Method Post -Uri "http://127.0.0.1:8787/cdn-cgi/handler/email?from=alerts@hdfcbank.net&to=arjun@pay.celebrare-events.in" -ContentType "message/rfc822" -Body $email
  }

  "spoofed" {
    $email = @"
From: fake-alerts@gmail.com
To: arjun@pay.celebrare-events.in
Subject: Credit Alert: Rs. 150.00 credited via UPI
Message-ID: <demo-spoof-102@gmail.com>
Authentication-Results: mx.cloudflare.net; dkim=fail; spf=fail; dmarc=fail

Dear Customer, Rs. 150.00 has been credited to your account linked to arjun.frames@okaxis via UPI Ref 998877665544.
"@
    Invoke-RestMethod -Method Post -Uri "http://127.0.0.1:8787/cdn-cgi/handler/email?from=fake-alerts@gmail.com&to=arjun@pay.celebrare-events.in" -ContentType "message/rfc822" -Body $email
  }

  "late-kavya" {
    $email = @"
From: alerts@icicibank.com
To: kavya@pay.celebrare-events.in
Subject: INR 120.00 credited to A/c
Message-ID: <demo-late-104@icicibank.com>
Authentication-Results: mx.cloudflare.net; dkim=pass header.d=icicibank.com; spf=pass smtp.mailfrom=icicibank.com; dmarc=pass

Dear Customer, Rs. 120.00 has been credited to your account linked to kavya.lens@okicici via UPI Ref 778899001122.
"@
    Invoke-RestMethod -Method Post -Uri "http://127.0.0.1:8787/cdn-cgi/handler/email?from=alerts@icicibank.com&to=kavya@pay.celebrare-events.in" -ContentType "message/rfc822" -Body $email
  }
}