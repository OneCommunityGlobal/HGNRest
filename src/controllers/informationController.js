// const mongoose = require('mongoose');
// const userProfile = require('../models/userProfile');
// const hasPermission = require('../utilities/permissions');
const escapeRegex = require('../utilities/escapeRegex');
const cacheClosure = require('../utilities/nodeCache');

// Only Owners add, edit or delete info texts
const refuseNonOwner = (req, res) => {
  if (req.body?.requestor?.role === 'Owner') return false;
  res.status(403).send({ error: 'You are not authorized to change info texts' });
  return true;
};

const informationController = function (Information) {
  const cache = cacheClosure();
  const getInformations = function (req, res) {
    // return all informations if cache is available
    if (cache.hasCache('informations')) {
      res.status(200).send(cache.getCache('informations'));
      return;
    }
    Information.find({}, 'infoName infoContent visibility')
      .then((results) => {
        // cache results
        cache.setCache('informations', results);
        res.status(200).send(results);
      })
      .catch((error) => res.status(404).send(error));
  };

  const addInformation = function (req, res) {
    if (refuseNonOwner(req, res)) return;
    Information.find({ infoName: { $regex: escapeRegex(req.body.infoName), $options: 'i' } })
      .then((result) => {
        if (result.length > 0) {
          res.status(400).send({
            error: `Info Name must be unique. Another infoName with name ${result[0].infoName} already exists. Please note that info names are case insensitive`,
          });
          return;
        }
        const _info = new Information();
        _info.infoName = req.body.infoName;
        _info.infoContent = req.body.infoContent || 'Unspecified';
        _info.visibility = req.body.visibility || '0';
        _info
          .save()
          .then((newInformation) => {
            // remove cache if cache is available
            if (cache.hasCache('informations')) {
              cache.removeCache('informations');
            }
            res.status(201).send(newInformation);
          })
          .catch((error) => res.status(400).send(error));
      })
      .catch((error) => res.status(500).send({ error }));
  };

  const deleteInformation = function (req, res) {
    if (refuseNonOwner(req, res)) return;
    Information.findOneAndDelete({ _id: req.params.id })
      .then((deletedInformation) => {
        // remove cache if cache is available
        if (cache.hasCache('informations')) {
          cache.removeCache('informations');
        }
        res.status(200).send(deletedInformation);
      })
      .catch((error) => res.status(400).send(error));
  };

  // Update existing information by id
  const updateInformation = function (req, res) {
    if (refuseNonOwner(req, res)) return;
    Information.findOneAndUpdate({ _id: req.params.id }, req.body, { new: true })
      .then((updatedInformation) => {
        if (cache.hasCache('informations')) {
          cache.removeCache('informations');
        }
        return res.status(200).send(updatedInformation);
      })
      .catch((error) => res.status(400).send(error));
  };

  return {
    getInformations,
    addInformation,
    updateInformation,
    deleteInformation,
  };
};

module.exports = informationController;
