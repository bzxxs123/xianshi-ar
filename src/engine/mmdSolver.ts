import * as THREE from 'three';
import type { LoadedCharacter } from './pmxBuilder';
import type { PmxIkData } from './pmxParser';

// Pre-allocated scratch math objects & ancestor buffer (ZERO per-frame GC pressure on mobile!)
const _goalWorld = new THREE.Vector3();
const _effWorld = new THREE.Vector3();
const _goalLocal = new THREE.Vector3();
const _effLocal = new THREE.Vector3();
const _axis = new THREE.Vector3();
const _deltaPos = new THREE.Vector3();
const _invMat = new THREE.Matrix4();
const _deltaQ = new THREE.Quaternion();
const _grantQ = new THREE.Quaternion();
const _identityQ = new THREE.Quaternion();
const _euler = new THREE.Euler();
const _unitX = new THREE.Vector3(1, 0, 0);
const _ancestorChain: THREE.Object3D[] = [];

/**
 * Updates world matrices only for a bone and its ancestor chain up to the SkinnedMesh root.
 * Reuses a pre-allocated scratch array to avoid 20,000+ allocations/sec during CCD IK dancing!
 */
function updateAncestorsWorld(bone: THREE.Object3D, stopAt: THREE.Object3D): void {
  _ancestorChain.length = 0;
  let cur: THREE.Object3D | null = bone;
  while (cur && cur !== stopAt) {
    _ancestorChain.push(cur);
    cur = cur.parent;
  }
  for (let i = _ancestorChain.length - 1; i >= 0; i--) {
    const obj = _ancestorChain[i];
    obj.updateMatrix();
    if (obj.parent) {
      obj.matrixWorld.multiplyMatrices(obj.parent.matrixWorld, obj.matrix);
    } else {
      obj.matrixWorld.copy(obj.matrix);
    }
  }
}

/**
 * Solves a single PMX CCD IK chain (legs, toes, etc.) faithfully in Three.js Right-Handed space.
 */
function solveIkChain(
  character: LoadedCharacter,
  ikBoneIndex: number,
  ik: PmxIkData
): void {
  const { bones, mesh } = character;
  if (!mesh) return;
  const ikBone = bones[ikBoneIndex];
  const targetBone = bones[ik.targetBoneIndex];
  if (!ikBone || !targetBone || ik.links.length === 0) return;

  updateAncestorsWorld(ikBone, mesh);
  _goalWorld.setFromMatrixPosition(ikBone.matrixWorld);

  const maxLoops = Math.min(ik.loopCount, 32);

  for (let iter = 0; iter < maxLoops; iter++) {
    updateAncestorsWorld(targetBone, mesh);
    _effWorld.setFromMatrixPosition(targetBone.matrixWorld);

    if (_effWorld.distanceToSquared(_goalWorld) < 1e-6) {
      break;
    }

    for (let l = 0; l < ik.links.length; l++) {
      const link = ik.links[l];
      const linkBone = bones[link.boneIndex];
      if (!linkBone) continue;

      const isXHinge =
        link.hasLimit &&
        Math.abs(link.minAngle[1]) < 1e-4 &&
        Math.abs(link.maxAngle[1]) < 1e-4 &&
        Math.abs(link.minAngle[2]) < 1e-4 &&
        Math.abs(link.maxAngle[2]) < 1e-4;

      if (iter === 0 && isXHinge) {
        _euler.setFromQuaternion(linkBone.quaternion, 'XYZ');
        if (_euler.x < Math.max(0.02, link.minAngle[0])) {
          _euler.set(Math.max(0.02, link.minAngle[0]), 0, 0, 'XYZ');
          linkBone.quaternion.setFromEuler(_euler);
        }
      }

      updateAncestorsWorld(linkBone, mesh);
      updateAncestorsWorld(targetBone, mesh);

      _effWorld.setFromMatrixPosition(targetBone.matrixWorld);
      _invMat.copy(linkBone.matrixWorld).invert();

      _effLocal.copy(_effWorld).applyMatrix4(_invMat);
      _goalLocal.copy(_goalWorld).applyMatrix4(_invMat);

      if (_effLocal.lengthSq() < 1e-10 || _goalLocal.lengthSq() < 1e-10) continue;
      _effLocal.normalize();
      _goalLocal.normalize();

      const dot = THREE.MathUtils.clamp(_effLocal.dot(_goalLocal), -1, 1);
      let angle = Math.acos(dot);
      if (angle < 1e-5) continue;
      if (angle > ik.angleLimit) angle = ik.angleLimit;

      _axis.crossVectors(_effLocal, _goalLocal);
      if (_axis.lengthSq() < 1e-10) continue;
      _axis.normalize();

      if (isXHinge) {
        const effLenSq = _effLocal.y * _effLocal.y + _effLocal.z * _effLocal.z;
        const goalLenSq = _goalLocal.y * _goalLocal.y + _goalLocal.z * _goalLocal.z;
        if (effLenSq < 1e-10 || goalLenSq < 1e-10) continue;
        let signedAngle = Math.atan2(_goalLocal.z, _goalLocal.y) - Math.atan2(_effLocal.z, _effLocal.y);
        if (signedAngle > Math.PI) signedAngle -= Math.PI * 2;
        else if (signedAngle < -Math.PI) signedAngle += Math.PI * 2;
        signedAngle = THREE.MathUtils.clamp(signedAngle, -ik.angleLimit, ik.angleLimit);
        if (Math.abs(signedAngle) < 1e-5) continue;
        _deltaQ.setFromAxisAngle(_unitX, signedAngle);
        linkBone.quaternion.multiply(_deltaQ);
        _euler.setFromQuaternion(linkBone.quaternion, 'XYZ');
        _euler.x = THREE.MathUtils.clamp(_euler.x, link.minAngle[0], link.maxAngle[0]);
        _euler.y = 0;
        _euler.z = 0;
        linkBone.quaternion.setFromEuler(_euler);
      } else {
        _deltaQ.setFromAxisAngle(_axis, angle);
        linkBone.quaternion.multiply(_deltaQ);
        if (link.hasLimit) {
          _euler.setFromQuaternion(linkBone.quaternion, 'YXZ');
          _euler.x = THREE.MathUtils.clamp(_euler.x, link.minAngle[0], link.maxAngle[0]);
          _euler.y = THREE.MathUtils.clamp(_euler.y, link.minAngle[1], link.maxAngle[1]);
          _euler.z = THREE.MathUtils.clamp(_euler.z, link.minAngle[2], link.maxAngle[2]);
          linkBone.quaternion.setFromEuler(_euler);
        }
      }
      linkBone.quaternion.normalize();
    }
  }
}

/**
 * Evaluates MMD IK chains and Grant-Parent (付与親) constraints in textbook PMX layer order.
 * Uses pre-filtered ikDeformIndices & grantDeformIndices so idle/pose frames skip 95% of bones
 * AND skip full-skeleton updateMatrixWorld(true) when IK is off!
 */
export function solveMmdConstraints(
  character: LoadedCharacter,
  enableIk: boolean,
  ikEnableMap?: Map<string, boolean>
): void {
  const { bones, boneRestPositions, pmxBones, ikDeformIndices, grantDeformIndices, mesh } = character;
  if (!mesh || bones.length === 0) return;

  const runIk = enableIk && ikDeformIndices.length > 0;
  if (runIk) {
    // Only refresh full skeleton world matrices when IK actually runs!
    mesh.updateMatrixWorld(true);
    for (let k = 0; k < ikDeformIndices.length; k++) {
      const idx = ikDeformIndices[k];
      const pb = pmxBones[idx];
      if (!pb.ik) continue;
      if (ikEnableMap?.get(pb.name) === false) continue;
      solveIkChain(character, idx, pb.ik);
    }
  }

  for (let k = 0; k < grantDeformIndices.length; k++) {
    const idx = grantDeformIndices[k];
    const pb = pmxBones[idx];
    const bone = bones[idx];
    const gpBone = bones[pb.grantParentIndex];

    if (pb.grantRotation) {
      const r = pb.grantRatio;
      if (r >= 0) {
        if (Math.abs(r - 1.0) < 1e-5) {
          _grantQ.copy(gpBone.quaternion);
        } else {
          _grantQ.copy(_identityQ).slerp(gpBone.quaternion, Math.min(r, 1));
        }
      } else {
        _deltaQ.copy(gpBone.quaternion).invert();
        if (Math.abs(r + 1.0) < 1e-5) {
          _grantQ.copy(_deltaQ);
        } else {
          _grantQ.copy(_identityQ).slerp(_deltaQ, Math.min(-r, 1));
        }
      }
      bone.quaternion.premultiply(_grantQ).normalize();
    }

    if (pb.grantTranslation) {
      _deltaPos.copy(gpBone.position).sub(boneRestPositions[pb.grantParentIndex]);
      bone.position.addScaledVector(_deltaPos, pb.grantRatio);
    }
  }
}
