Check mark: ✅
Cross Mark: ❌

# ForcePwd

> ## Negative Cases

1. ✅ Returns a `401 Unauthorized` status if the token from the login answer is missing, too old or not valid.
2. ✅ Returns a `401 Unauthorized` status if the password has changed since the token was made.
3. ✅ Returns a `404 Not Found` status if the user does not exist.
4. ✅ Returns a `400 Bad Request` status if the new password is the current one.
5. ✅ Returns a `500 Internal Error` status with the error details if finding userProfile fails.
6. ✅ Returns a `500 Internal Error` status with the error details if new password fails to save.

> ## Positive Cases

1. ✅ Returns a `200 OK` status with a success message "password Reset" for the user in the token.
2. ✅ Ends the temporary password with the change.
