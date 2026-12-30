const formInjuryPipeline = (match = {}, normalizeSeverity = false) => {
  const pipeline = [
    {
      $match: {
        description: { $type: 'string', $ne: '' },
        workerCategory: { $type: 'string', $ne: '' },
      },
    },
  ];

  if (normalizeSeverity) {
    pipeline.push({
      $addFields: {
        severity: {
          $switch: {
            branches: [
              { case: { $eq: ['$severity', 'Minor'] }, then: 'Low' },
              { case: { $eq: ['$severity', 'Major'] }, then: 'Medium' },
              { case: { $eq: ['$severity', 'Critical'] }, then: 'Serious' },
            ],
            default: '$severity',
          },
        },
      },
    });
  }

  pipeline.push({ $match: match });

  return {
    $unionWith: {
      coll: 'injurySeverity',
      pipeline,
    },
  };
};

module.exports = formInjuryPipeline;
