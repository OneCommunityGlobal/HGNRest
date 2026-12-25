// Same rule as isQualifiedForBio in HighestGoodNetworkApp src/utils/bioQualification.js; change both together
const BIO_MIN_TANGIBLE_HOURS = 80;
const BIO_MIN_VALID_SUMMARIES = 8;

/** True when a report row's bio is requested, or it meets both minimums and its bio is not posted yet. */
const isQualifiedForBio = (summary) => {
  if (!summary) return false;

  // A requested bio always qualifies, whatever the hours and summaries
  if (summary.bioPosted === 'requested') {
    return true;
  }

  // Aggregation skips Mongoose casting, so weeklySummariesCount may be a string
  const tangibleHrs = Number(summary.totalTangibleHrs);
  const validSummaries = Number(summary.weeklySummariesCount);

  return (
    tangibleHrs >= BIO_MIN_TANGIBLE_HOURS &&
    validSummaries >= BIO_MIN_VALID_SUMMARIES &&
    summary.bioPosted !== 'posted'
  );
};

module.exports = { isQualifiedForBio, BIO_MIN_TANGIBLE_HOURS, BIO_MIN_VALID_SUMMARIES };
