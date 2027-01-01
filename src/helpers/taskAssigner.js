// Records who assigned each person to a task (Deadline Administration, Task 17).
// The assigner is stored per resource, because one task can be assigned to several people
// by different users. Only the server sets these fields: values sent by a client are ignored.

const toPlain = (resource) => resource?.toObject?.() ?? resource;

const userKey = (resource) => (resource?.userID ? String(resource.userID) : null);

// People already on the task keep their assigner. People being added get the requestor.
const applyAssigner = (oldResources, newResources, requestorId, now = new Date()) => {
  const existing = new Map(
    (oldResources || [])
      .map(toPlain)
      .filter(userKey)
      .map((resource) => [userKey(resource), resource]),
  );

  return (newResources || []).map((item) => {
    const { assignedBy, assignedDatetime, ...resource } = toPlain(item);
    const previous = existing.get(userKey(resource));
    const source = previous ?? { assignedBy: requestorId, assignedDatetime: now };

    if (source.assignedBy) resource.assignedBy = source.assignedBy;
    if (source.assignedDatetime) resource.assignedDatetime = source.assignedDatetime;
    return resource;
  });
};

module.exports = { applyAssigner };
